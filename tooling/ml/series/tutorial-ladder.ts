// SPEC: _spec/ml-tutorial-curriculum.puml, _spec/ml-cc-tracking.puml
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { LadderSideDriver } from "../../../packages/runtime/src/ladder/drivers";
import { gate } from "../../../packages/runtime/src/ladder/gate";
import { EXPERIMENT_OPENING_VERSION } from "../../../packages/runtime/src/ladder/openings";
import { ladderGameShape, type LadderGameRecord } from "../../../packages/runtime/src/ladder/record";
import { schedule, type PairedUnit } from "../../../packages/runtime/src/ladder/schedule";
import { mulberry32 } from "../../../packages/starchess-core/src/index";
import {
  FROZEN_MODEL_ID,
  loadFrozenModel,
  planMl,
  type FrozenMlModel,
  type MlPlanningProfile,
} from "../../../packages/starchess-ml/src/index";
import { runMlLadderGame } from "./ml-cc-session";
import {
  PROMOTION_OPENING_PANELS,
  TUTORIAL_OPENING_PANELS,
  tutorialOpeningForSeed,
  tutorialOpenings,
  type PanelOpening,
  type TutorialPanelPhase,
} from "./panel";
import { withPlanningDeadline } from "./stockfish-gate";
import { verifyThreeWayPairing } from "./three-way-ladder";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const frozen = "frozen-ml";
const version = "chess-coach.ml-tutorial-ladder.v1";
const budgetMs = 500;
const confidence = 0.95;
const bootstrap = 6000;
const targetElo = 25;
const combined = { visibleMines: true, marineCapture: true, minePlacement: true } as const satisfies MlPlanningProfile;
const promotionProfiles = {
  "promotion-shield": { ...combined, promotionShield: true },
  "runner-mines": { ...combined, runnerMines: true },
  "promotion-defense": { ...combined, promotionShield: true, runnerMines: true },
} as const satisfies Record<string, MlPlanningProfile>;
const profiles = {
  control: undefined,
  "visible-mines": { visibleMines: true },
  "marine-capture": { visibleMines: true, marineCapture: true },
  "mine-placement": { visibleMines: true, minePlacement: true },
  combined,
  ...promotionProfiles,
} as const satisfies Record<string, MlPlanningProfile | undefined>;

type Profile = keyof typeof profiles;
type Predeclaration = ReturnType<typeof predeclare>;
type PilotBasis = { summarySha256: string; predeclarationSha256: string; pairs: number; scoreDeviation: number };
type EarlierFinal = { sha256: string; openings: readonly Pick<PanelOpening, "seedIndex" | "identity">[] };
type PlannerMeasurements = { elapsed: number[]; actionKinds: Record<string, number>; stimCaptures: number };
type PairReceipt = {
  predeclarationSha256: string;
  openingIdentity: string;
  records: readonly [LadderGameRecord, LadderGameRecord];
  incumbent: PlannerMeasurements;
  challenger: PlannerMeasurements;
};

const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const sha256 = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const isPromotionProfile = (profile: Profile) => Object.hasOwn(promotionProfiles, profile);
const openingPanels = (profile: Profile) => isPromotionProfile(profile) ? PROMOTION_OPENING_PANELS : TUTORIAL_OPENING_PANELS;

export function tutorialMatchup(profile: Profile) {
  const incumbent = isPromotionProfile(profile) ? combined : null;
  return {
    baseline: incumbent ? `${frozen}:combined` : frozen,
    candidate: `${frozen}:${profile}`,
    plannerOptions: {
      baseline: incumbent,
      challenger: profiles[profile] ?? null,
    },
  };
}

function score(record: LadderGameRecord, script: string): number {
  assert(record.outcome);
  if (record.outcome.winner === null) return 0.5;
  return Number((record.outcome.winner === record.colourOfA ? record.a : record.b) === script);
}

export function summarizeTutorialLadder(units: readonly PairedUnit[], records: readonly LadderGameRecord[], profile: Profile) {
  assert(units.length > 0);
  const { baseline, candidate } = tutorialMatchup(profile);
  assert(units.every(({ a, b }) => a === baseline && b === candidate), "Unexpected matchup");
  verifyThreeWayPairing(units, records);
  assert(records.every((record) => record.provenance.modelId === FROZEN_MODEL_ID), "Unexpected model identity");
  const byUnit = new Map<string, LadderGameRecord[]>();
  for (const record of records) {
    const pair = byUnit.get(record.unitId) ?? [];
    pair.push(record);
    byUnit.set(record.unitId, pair);
  }
  const eligiblePairs = units.map(({ unitId }) => byUnit.get(unitId)!)
    .filter((pair) => pair.every(({ status, usedFallback }) => status === "finished" && !usedFallback));
  const eligible = eligiblePairs.flat();
  const scores = eligiblePairs.map(([first, second]) => (score(first!, candidate) + score(second!, candidate)) / 2);
  const mean = scores.length ? scores.reduce((sum, next) => sum + next, 0) / scores.length : null;
  const deviation = mean !== null && scores.length > 1
    ? Math.sqrt(scores.reduce((sum, next) => sum + (next - mean) ** 2, 0) / (scores.length - 1))
    : null;
  const scoreDifference = 1 / (1 + 10 ** (-targetElo / 400)) - 0.5;
  const suggestedFinalPairs = deviation !== null && eligiblePairs.length === units.length
    ? Math.max(40, Math.ceil(((1.96 + 0.842) * deviation / scoreDifference) ** 2))
    : null;
  const counts = { wins: 0, draws: 0, losses: 0, aborts: 0, fallbacks: 0, timeouts: 0 };
  for (const record of eligible) {
    const value = score(record, candidate);
    counts[value === 1 ? "wins" : value === 0.5 ? "draws" : "losses"]++;
  }
  for (const record of records) {
    if (record.status === "aborted") counts.aborts++;
    if (record.abort?.reason === "timeout") counts.timeouts++;
    if (record.usedFallback) counts.fallbacks++;
  }
  const verdict = gate(eligible, {
    baseline, candidate, kind: "superior", marginElo: 0, minFinishedUnits: units.length,
    maxCandidateAbortRate: 0, level: confidence, bootstrap,
  });
  return {
    declaredPairs: units.length,
    eligiblePairs: eligiblePairs.length,
    counts,
    pairScoreMean: mean,
    pairScoreStandardDeviation: deviation,
    suggestedFinalPairs,
    gate: verdict,
    qualified: verdict.decision === "pass" && verdict.statistic >= targetElo,
  };
}

function sourceDigest(): string {
  const patterns = [
    "packages/{starchess-core,contracts,policy,runtime,starchess-ml}/src/**/*",
    "tooling/ml/series/{panel,stockfish-gate,three-way-ladder,tutorial-ladder}.ts",
    "pnpm-lock.yaml",
  ];
  const sources = patterns.flatMap((pattern) => [...new Bun.Glob(pattern).scanSync({ cwd: root })]).sort();
  return sha256(JSON.stringify(sources.map((file) => [file, sha256(readFileSync(join(root, file)))])));
}

function predeclare(
  phase: TutorialPanelPhase,
  profile: Profile,
  pairs: number,
  parallel: number,
  inputDigest: string,
  pilot: PilotBasis | null,
  earlierFinal: EarlierFinal | null,
) {
  const panel = tutorialOpenings(phase, pairs, earlierFinal?.openings, openingPanels(profile));
  const revision = Bun.spawnSync({ cmd: ["git", "rev-parse", "HEAD"], cwd: root });
  assert(revision.success, "Cannot identify the engine revision");
  const openings = panel.openings.map(({ seedIndex, identity, opening }) => ({
    seedIndex, identity, prologueWindows: opening.prologueWindows, historyTailDigest: opening.session.history.at(-1),
  }));
  const matchup = tutorialMatchup(profile);
  return {
    version, phase, profile, parallel, ...matchup,
    modelId: FROZEN_MODEL_ID,
    sourceDigest: inputDigest,
    pilot,
    earlierFinalSha256: earlierFinal?.sha256 ?? null,
    engineBaseCommit: revision.stdout.toString().trim(),
    clock: { budgetMs, boundary: "headless planner call after recipient observation production" },
    rng: "mulberry32 seeded by opening identity and turn, shared across seats and color halves",
    gate: {
      confidence, bootstrap, marginElo: 0, minimumPointEstimateElo: targetElo,
      minFinishedUnits: pairs, externalFallbackAllowed: false,
    },
    power: { targetElo, nullElo: 0, targetPower: 0.8, minimumFinalPairs: 40 },
    panel: { settings: panel.settings, priorIdentityCount: panel.priorIdentityCount, skipped: panel.skipped, openings },
    units: schedule([matchup.baseline, matchup.candidate], {
      games: pairs,
      seeds: openings.map(({ seedIndex }) => ({ seedIndex, split: "heldOut" })),
    }).units,
  };
}

function measurements(): PlannerMeasurements {
  return { elapsed: [], actionKinds: {}, stimCaptures: 0 };
}

function driver(scriptId: string, profile: MlPlanningProfile | undefined, model: FrozenMlModel,
  seed: number, stats: PlannerMeasurements): LadderSideDriver {
  return {
    kind: "snapshot",
    scriptId,
    recipientObservation: true,
    async plan(snapshot, context) {
      const start = performance.now();
      try {
        const result = await withPlanningDeadline(context.side, budgetMs, () => ({
          actions: planMl(snapshot, { ...context, rng: mulberry32(seed ^ snapshot.turn) }, model, profile),
        }));
        for (const { kind } of result.actions) stats.actionKinds[kind] = (stats.actionKinds[kind] ?? 0) + 1;
        const capture = result.actions.find((action) => action.kind === "classical");
        if (capture && capture.from[0] !== capture.to[0] && result.actions.some((a) => a.kind === "stimStep" && a.to === capture.from)) {
          stats.stimCaptures++;
        }
        return result;
      } finally {
        stats.elapsed.push(performance.now() - start);
      }
    },
  };
}

async function playPair(declaration: Predeclaration, predeclarationSha256: string, model: FrozenMlModel,
  index: number): Promise<PairReceipt> {
  const unit = declaration.units[index]!;
  const { seedIndex, identity } = declaration.panel.openings[index]!;
  assert.equal(seedIndex, unit.seed.seedIndex);
  const entry = tutorialOpeningForSeed(seedIndex);
  assert.equal(entry.identity, identity, "Opening identity drift");
  assert.equal(entry.opening.session.history.at(-1), declaration.panel.openings[index]!.historyTailDigest, "Opening history drift");
  const seed = Number.parseInt(identity.slice(0, 8), 16);
  const incumbent = measurements();
  const challenger = measurements();
  const config = {
    scripts: {
      [declaration.baseline]: driver(
        declaration.baseline, declaration.plannerOptions.baseline ?? undefined, model, seed, incumbent,
      ),
      [declaration.candidate]: driver(
        declaration.candidate, declaration.plannerOptions.challenger ?? undefined, model, seed, challenger,
      ),
    },
    openingSource: {
      version: EXPERIMENT_OPENING_VERSION,
      load(requestedSeed: number) {
        assert.equal(requestedSeed, seedIndex);
        return entry.opening;
      },
    },
    provenance: { modelId: model.modelId },
  } as const;
  const mlIds = [declaration.baseline, declaration.candidate];
  const white = await runMlLadderGame(unit, 0, config, mlIds);
  const black = await runMlLadderGame(unit, 1, config, mlIds);
  return { predeclarationSha256, openingIdentity: identity, records: [white, black], incumbent, challenger };
}

const receiptPath = (destination: string, index: number) => join(destination, "pairs", `${index}.json`);

async function playShard(destination: string, digest: string, rank: number) {
  checkCachePath(destination);
  const text = await Bun.file(join(destination, "predeclaration.json")).text();
  assert.equal(sha256(text), digest, "Predeclaration drift");
  const declaration = JSON.parse(text) as Predeclaration;
  assert.equal(declaration.version, version);
  assert.equal(declaration.sourceDigest, sourceDigest(), "Planner sources changed after predeclaration");
  assert(rank >= 0 && rank < declaration.parallel && Number.isInteger(rank), "Invalid worker shard");
  const model = loadFrozenModel();
  assert.equal(declaration.modelId, model.modelId);
  for (let index = rank; index < declaration.units.length; index += declaration.parallel) {
    const result = await playPair(declaration, digest, model, index);
    const path = receiptPath(destination, index);
    await Bun.write(`${path}.partial`, json(result));
    renameSync(`${path}.partial`, path);
  }
}

function collectMeasurements(chunks: readonly PlannerMeasurements[]) {
  const elapsed = chunks.flatMap((chunk) => chunk.elapsed).sort((left, right) => left - right);
  const actionKinds: Record<string, number> = {};
  for (const chunk of chunks) {
    for (const [kind, count] of Object.entries(chunk.actionKinds)) actionKinds[kind] = (actionKinds[kind] ?? 0) + count;
  }
  return {
    calls: elapsed.length,
    meanMs: elapsed.length ? elapsed.reduce((sum, next) => sum + next, 0) / elapsed.length : null,
    p95Ms: elapsed[Math.ceil(elapsed.length * 0.95) - 1] ?? null,
    maxMs: elapsed.at(-1) ?? null,
    actionKinds,
    stimCaptures: chunks.reduce((total, chunk) => total + chunk.stimCaptures, 0),
  };
}

function checkCachePath(destination: string) {
  const cache = join(root, ".cache");
  const path = relative(cache, destination);
  assert(path && !path.startsWith("..") && !isAbsolute(path), "Output must be under the checkout's .cache directory");
  let existing = destination;
  while (!existsSync(existing)) existing = dirname(existing);
  assert.equal(realpathSync(existing), existing, "Tutorial ladder cache paths must use real directories");
}

function outputPath(phase: TutorialPanelPhase, out: string | undefined) {
  if (out === undefined) {
    const parent = join(root, ".cache", "ml");
    checkCachePath(parent);
    mkdirSync(parent, { recursive: true });
    return mkdtempSync(join(parent, `tutorial-${phase}-`));
  }
  const destination = resolve(out);
  checkCachePath(destination);
  mkdirSync(dirname(destination), { recursive: true });
  mkdirSync(destination);
  return destination;
}

function readPilot(file: string, profile: Profile, pairs: number, inputDigest: string): PilotBasis {
  const text = readFileSync(file, "utf8");
  const result = JSON.parse(text);
  assert(result?.version === version && result.phase === "pilot", "Expected a tutorial pilot summary");
  assert.equal(result.profile, profile, "Pilot profile does not match confirmation");
  assert.equal(result.modelId, FROZEN_MODEL_ID, "Pilot used a different model");
  assert.equal(result.sourceDigest, inputDigest, "Planner sources changed since the pilot");
  assert.equal(result.declaredPairs, result.eligiblePairs, "Pilot has ineligible pairs");
  assert.equal(result.suggestedFinalPairs, pairs, "Use the pilot's suggestedFinalPairs");
  assert(Number.isFinite(result.pairScoreStandardDeviation), "Pilot did not estimate paired variation");
  return {
    summarySha256: sha256(text),
    predeclarationSha256: result.predeclarationSha256,
    pairs: result.declaredPairs,
    scoreDeviation: result.pairScoreStandardDeviation,
  };
}

function readEarlierFinal(file: string, profile: Profile): EarlierFinal {
  const text = readFileSync(file, "utf8");
  const manifest = JSON.parse(text);
  assert(manifest?.version === version && manifest.phase === "final", "Expected a final predeclaration");
  const openings: EarlierFinal["openings"] = manifest.panel.openings;
  const panels = isPromotionProfile(profile)
    ? [TUTORIAL_OPENING_PANELS.final, PROMOTION_OPENING_PANELS.final]
    : [TUTORIAL_OPENING_PANELS.final];
  assert(openings.length > 0 && openings.every(({ seedIndex, identity }) =>
    Number.isSafeInteger(seedIndex) && /^[a-f0-9]{64}$/.test(identity)) &&
    panels.some(({ firstSeed, lastSeed }) => openings.every(({ seedIndex }) => seedIndex >= firstSeed && seedIndex <= lastSeed)),
  "Invalid earlier final openings");
  return { sha256: sha256(text), openings };
}

async function main() {
  const { values } = parseArgs({ args: Bun.argv.slice(2), options: {
    phase: { type: "string" }, profile: { type: "string" }, pairs: { type: "string" },
    parallel: { type: "string", default: "4" }, out: { type: "string" }, "pilot-summary": { type: "string" },
    "after-final": { type: "string" },
  } });
  assert(values.phase && Object.hasOwn(TUTORIAL_OPENING_PANELS, values.phase), "Expected --phase practice|ablation|pilot|final");
  assert(values.profile && Object.hasOwn(profiles, values.profile), `Expected --profile ${Object.keys(profiles).join("|")}`);
  const phase = values.phase as TutorialPanelPhase;
  const profile = values.profile as Profile;
  assert(profile !== "control" || phase === "practice", "The identical-model control is for practice");
  const pairs = Number(values.pairs);
  const requestedParallel = Number(values.parallel);
  assert(Number.isInteger(pairs) && pairs > 0 && pairs <= openingPanels(profile)[phase].capacity, "Invalid --pairs");
  assert(Number.isInteger(requestedParallel) && requestedParallel > 0 && requestedParallel <= 12, "Invalid --parallel");
  const pilotSummary = values["pilot-summary"];
  assert((phase === "final") === (pilotSummary !== undefined), "--pilot-summary is required for final");
  const earlierFinalPath = values["after-final"];
  assert(phase === "final" || earlierFinalPath === undefined, "--after-final applies to final");
  const parallel = Math.min(pairs, requestedParallel);
  const inputDigest = sourceDigest();
  const pilot = pilotSummary === undefined ? null : readPilot(pilotSummary, profile, pairs, inputDigest);
  const earlierFinal = earlierFinalPath === undefined ? null : readEarlierFinal(earlierFinalPath, profile);
  const destination = outputPath(phase, values.out);
  mkdirSync(join(destination, "pairs"));
  const declaration = predeclare(phase, profile, pairs, parallel, inputDigest, pilot, earlierFinal);
  const text = json(declaration);
  const digest = sha256(text);
  await Bun.write(join(destination, "predeclaration.json"), text);
  console.log(`Predeclared ${profile} on ${pairs} ${phase} pairs in ${destination} (${digest})`);
  const started = performance.now();
  if (parallel === 1) {
    await playShard(destination, digest, 0);
  } else {
    const workers = Array.from({ length: parallel }, (_, rank) => Bun.spawn({
      cmd: [process.execPath, "--no-env-file", "--no-install", fileURLToPath(import.meta.url), "--pair-worker", destination, digest, String(rank)],
      cwd: root,
      stdout: "inherit",
      stderr: "inherit",
    }));
    const exits = await Promise.all(workers.map((worker) => worker.exited));
    assert(exits.every((code) => code === 0), `Tutorial ladder worker failure (${exits.join(", ")})`);
  }
  const receipts = await Promise.all(declaration.units.map(async (_unit, index) => {
    const receipt = await Bun.file(receiptPath(destination, index)).json() as PairReceipt;
    assert.equal(receipt.predeclarationSha256, digest);
    assert.equal(receipt.openingIdentity, declaration.panel.openings[index]!.identity);
    return receipt;
  }));
  const records = receipts.flatMap((receipt) => receipt.records.map((record) => ladderGameShape.parse(record)));
  const summary = {
    version, phase, profile, parallel, destination, predeclarationSha256: digest, modelId: declaration.modelId,
    sourceDigest: declaration.sourceDigest,
    wallMs: performance.now() - started,
    ...summarizeTutorialLadder(declaration.units, records, profile),
    timing: {
      incumbent: collectMeasurements(receipts.map(({ incumbent }) => incumbent)),
      challenger: collectMeasurements(receipts.map(({ challenger }) => challenger)),
    },
  };
  await Bun.write(join(destination, "summary.json"), json(summary));
  console.log(json(summary));
  if (phase === "final") process.exitCode = summary.qualified ? 0 : summary.gate.exitCode || 1;
}

if (import.meta.main) {
  if (Bun.argv[2] === "--pair-worker") await playShard(Bun.argv[3]!, Bun.argv[4]!, Number(Bun.argv[5]));
  else await main();
}
