// Bounded debug: train ONE BC episode at the current learning rate on real
// harvested windows, then re-score the same windows with the proposed record
// to measure the per-episode teacher-logit shift. Informs the lr choice for
// the learning-contract change (operator option 2).
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { FEATURE_VERSION, FEATURES } from "../../packages/policy/src/index";

const sha256 = (value: string | Uint8Array): string => createHash("sha256").update(value).digest("hex");
import { encodeScoreRequestChecked } from "../../packages/contracts/src/inference";
import { CheckpointScorer } from "../../packages/runtime/src/ladder/checkpoint-port";
import { buildBcDecision, groupBcEpisodes, harvestBcWindows, planBcDecision } from "../../packages/runtime/src/ladder/bc-campaign";
import { NativeLearner } from "../../packages/runtime/src/native-learner";
import { ProcessTransport } from "../../packages/runtime/src/process-transport";
import { selectedIndex } from "../../packages/runtime/src/policy-session";

const base = fileURLToPath(new URL("../../target/debug/", import.meta.url));
const root = mkdtempSync("/tmp/opencode/bc-lr-probe-");
const clock = process.hrtime.bigint;

const spawned = Bun.spawnSync([`${base}examples/initial-record`], { env: { RAYON_NUM_THREADS: "2" }, stdout: "pipe", stderr: "pipe", timeout: 10_000 });
const initialBytes = Uint8Array.from(spawned.stdout);
const initialModelId = sha256(initialBytes);
writeFileSync(`${root}/initial.bpk`, initialBytes, { mode: 0o600 });
const config = { version: "chess-coach.model-config.v1", architecture: "mlp-relu-32", featureVersion: FEATURE_VERSION, inputFeatures: FEATURES, hiddenUnits: 32, recordSha256: initialModelId };
writeFileSync(`${root}/config.json`, JSON.stringify(config));
process.stdout.write(`initial model ${initialModelId.slice(0, 12)}\n`);

const { windows } = await harvestBcWindows({ seeds: [100], units: 1, maxWindows: 4 });
const covered = windows.filter((w) => w.teacherRank !== null).slice(0, 12);
process.stdout.write(`covered windows: ${covered.length}\n`);

// Fresh windows the episode never trains on: seed 101.
const freshHarvest = await harvestBcWindows({ seeds: [101], units: 1, maxWindows: 4 });
const freshCovered = freshHarvest.windows.filter((w) => w.teacherRank !== null).slice(0, 12);
process.stdout.write(`fresh windows (seed 101): ${freshCovered.length}\n`);

const scorerOf = (recordPath: string, modelId: string) =>
  new CheckpointScorer({ executable: `${base}policy-score`, configPath: `${root}/config.json`, recordPath, modelId, clockNs: clock, workDeadlineNs: clock() + 120_000_000_000n, windowBudgetMs: 30_000 });

const logitsOf = async (scorer: CheckpointScorer, plans: ReturnType<typeof planBcDecision>[]): Promise<number[][]> => {
  const out: number[][] = [];
  for (const plan of plans) {
    const raw = await scorer.score(encodeScoreRequestChecked(plan.request).json);
    out.push((JSON.parse(raw.json) as { logits: number[] }).logits);
  }
  return out;
};

const plans = covered.map((window, ordinal) => planBcDecision({ window, episodeIndex: 0, ordinal, modelId: initialModelId }));
const scorerBefore = scorerOf(`${root}/initial.bpk`, initialModelId);
const before = await logitsOf(scorerBefore, plans);
await scorerBefore.close();

// One episode at the current lr.
mkdirSync(`${root}/ep`, { recursive: true });
const epStart = clock();
writeFileSync(`${root}/ep/model.bpk`, initialBytes, { mode: 0o600 });
writeFileSync(`${root}/ep/config.json`, JSON.stringify(config));
const epScorer = scorerOf(`${root}/ep/model.bpk`, initialModelId);
const transport = new ProcessTransport({ runtime: "native", executable: `${base}policy-channel`, arguments: [`${root}/ep/config.json`, `${root}/ep/model.bpk`, "bc-lr-probe"], cwd: root },
  { frameBytes: 8 * 1024 * 1024, stdoutBytes: 16 * 1024 * 1024, stderrBytes: 65536 }, clock);
const learner = new NativeLearner("bc-lr-probe", initialModelId, transport, clock, epStart + 120_000_000_000n, epStart + 130_000_000_000n);
await learner.begin(0);
for (const [ordinal, window] of covered.entries()) {
  const decision = buildBcDecision({ window, episodeIndex: 0, ordinal, modelId: initialModelId, logits: before[ordinal]!, plan: plans[ordinal]! });
  await learner.accumulate({ journal: decision.journal, digest: decision.digest, features: decision.features });
}
const proposal = await learner.propose(1);
if (proposal.kind !== "proposed") throw new Error(`probe: PROPOSAL ${proposal.kind}`);
await learner.close();
await epScorer.close();
const proposedBytes = Uint8Array.from(proposal.record);
const proposedModelId = sha256(proposedBytes);
process.stdout.write(`proposed model ${proposedModelId.slice(0, 12)} objective=${proposal.objective.toFixed(4)}\n`);

// Re-score the same windows AND the fresh seed-101 windows with the proposed record.
writeFileSync(`${root}/proposed.bpk`, proposedBytes, { mode: 0o600 });
writeFileSync(`${root}/proposed-config.json`, JSON.stringify({ ...config, recordSha256: proposedModelId }));
const afterPlans = covered.map((window, ordinal) => planBcDecision({ window, episodeIndex: 0, ordinal, modelId: proposedModelId }));
const freshPlans = freshCovered.map((window, ordinal) => planBcDecision({ window, episodeIndex: 99, ordinal, modelId: proposedModelId }));
const scorerAfter = new CheckpointScorer({ executable: `${base}policy-score`, configPath: `${root}/proposed-config.json`, recordPath: `${root}/proposed.bpk`, modelId: proposedModelId, clockNs: clock, workDeadlineNs: clock() + 120_000_000_000n, windowBudgetMs: 30_000 });
const after = await logitsOf(scorerAfter, afterPlans);
const freshLogits = await logitsOf(scorerAfter, freshPlans);
await scorerAfter.close();

let teacherGains = 0;
let trainedArgmax = 0;
for (const [ordinal, window] of covered.entries()) {
  const rank = window.teacherRank!;
  const beforeLogits = before[ordinal]!;
  const afterLogits = after[ordinal]!;
  const beforeTeacher = beforeLogits[rank]!;
  const afterTeacher = afterLogits[rank]!;
  const argmaxBefore = selectedIndex(beforeLogits, plans[ordinal]!.keys, "argmax", null);
  const argmaxAfter = selectedIndex(afterLogits, plans[ordinal]!.keys, "argmax", null);
  if (argmaxAfter === rank) trainedArgmax += 1;
  teacherGains += afterTeacher - beforeTeacher;
  process.stdout.write(
    `w${ordinal}: teacherLogit ${beforeTeacher.toFixed(6)} -> ${afterTeacher.toFixed(6)} | ` +
    `maxBefore ${Math.max(...beforeLogits).toFixed(6)} maxAfter ${Math.max(...afterLogits).toFixed(6)} | ` +
    `argmax ${argmaxBefore === rank ? "TEACHER" : argmaxBefore} -> ${argmaxAfter === rank ? "TEACHER" : argmaxAfter}\n`,
  );
}
process.stdout.write(`mean teacher-logit gain per episode (${covered.length} windows): ${(teacherGains / covered.length).toFixed(6)}\n`);
process.stdout.write(`TRAINED-window argmax agreement after one episode: ${trainedArgmax}/${covered.length}\n`);
let freshArgmax = 0;
for (const [ordinal, window] of freshCovered.entries()) {
  const rank = window.teacherRank!;
  const argmaxFresh = selectedIndex(freshLogits[ordinal]!, freshPlans[ordinal]!.keys, "argmax", null);
  if (argmaxFresh === rank) freshArgmax += 1;
}
process.stdout.write(`FRESH-window (seed 101) argmax agreement after training on seed 100 only: ${freshArgmax}/${freshCovered.length}\n`);
