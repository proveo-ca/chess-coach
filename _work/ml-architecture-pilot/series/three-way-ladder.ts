// SPEC: _spec/ml-three-way-ladder.puml
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { LadderSideDriver } from "../../../packages/runtime/src/ladder/drivers";
import { gate } from "../../../packages/runtime/src/ladder/gate";
import { EXPERIMENT_OPENING_VERSION } from "../../../packages/runtime/src/ladder/openings";
import { rate } from "../../../packages/runtime/src/ladder/rating";
import { runLadderGame, type LadderGameRecord, type LadderReplayStep } from "../../../packages/runtime/src/ladder/runner";
import { schedule, type PairedUnit } from "../../../packages/runtime/src/ladder/schedule";
import { strategicDriver, STRATEGIC_SCRIPT_ID } from "../../../packages/runtime/src/ladder/strategic-script";
import { select, type SearchHooks } from "../search";
import { threeWayOpenings, THREE_WAY_OPENING_SETTINGS, type PanelOpening } from "./panel";
import { prepareDistilled } from "./search-distillation";
import { prepareStaged } from "./staged-plans";
import { buildThreeWayReplay, encodeThreeWayReviewExport, type ThreeWayReviewGame } from "./three-way-replay";

export const STAGED_SCRIPT_ID = "adjutant-search-staged";
export const ML_SCRIPT_ID = "adjutant-search-distilled";
export const THREE_WAY_MATCHUPS = [
  { id: "ml-vs-strategic", baseline: STRATEGIC_SCRIPT_ID, candidate: ML_SCRIPT_ID },
  { id: "staged-vs-strategic", baseline: STRATEGIC_SCRIPT_ID, candidate: STAGED_SCRIPT_ID },
  { id: "ml-vs-staged", baseline: STAGED_SCRIPT_ID, candidate: ML_SCRIPT_ID },
] as const;
const SCRIPTS = [STRATEGIC_SCRIPT_ID, STAGED_SCRIPT_ID, ML_SCRIPT_ID] as const;
const LEVEL = 1 - 0.05 / THREE_WAY_MATCHUPS.length;
const BOOTSTRAP = 6000;
const PAIRS = THREE_WAY_OPENING_SETTINGS.pairedCount;
const FROZEN_ML = {
  policyId: "4d6b6d1ed1058c83902ba981cc0539892e4545be0e82bd4ecfc41075fe948f90",
  valueId: "08c95d7ec9bf0b7f0fd6688360ec7d3d0355eff64d863342c1f9c1453deea1e6",
  modelId: "dec3187087734463557ebec0d274a7295d0c5d67e597f8aed2edb0affa64fe13",
  valueTrainingGames: 18,
} as const;

type Matchup = (typeof THREE_WAY_MATCHUPS)[number];
type Script = (typeof SCRIPTS)[number];
type TrialGroup = { matchup: Matchup; units: readonly PairedUnit[] };

const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export function scheduleThreeWay(openings: readonly Pick<PanelOpening, "seedIndex" | "identity">[]) {
  assert.equal(openings.length, PAIRS, "Wrong holdout opening count");
  assert.equal(new Set(openings.map(({ identity }) => identity)).size, PAIRS, "Duplicate opening position");
  const { units } = schedule(SCRIPTS, {
    games: PAIRS,
    seeds: openings.map(({ seedIndex }) => ({ seedIndex, split: "heldOut" })),
  });
  return THREE_WAY_MATCHUPS.map((matchup) => {
    const group = units.filter(({ a, b }) =>
      a === matchup.baseline && b === matchup.candidate || a === matchup.candidate && b === matchup.baseline);
    assert.deepEqual(group.map(({ seed }) => seed.seedIndex), openings.map(({ seedIndex }) => seedIndex));
    return { matchup, units: group };
  });
}

export function verifyThreeWayPairing(units: readonly PairedUnit[], records: readonly LadderGameRecord[]) {
  assert.equal(records.length, units.length * 2, "Missing or excess games");
  const unwritten = new Set(units.flatMap(({ unitId, games }) => games.map(({ colourOfA }) => `${unitId}:${colourOfA}`)));
  assert.equal(unwritten.size, units.length * 2, "Repeated paired unit");
  const byUnit = new Map(units.map((unit) => [unit.unitId, unit]));
  for (const record of records) {
    const unit = byUnit.get(record.unitId);
    assert(unit, "Unexpected paired unit");
    assert(unwritten.delete(record.recordId) && record.recordId === `${unit.unitId}:${record.colourOfA}`, "Unexpected or repeated color");
    assert.equal(record.a, unit.a);
    assert.equal(record.b, unit.b);
    assert.equal(record.seedIndex, unit.seed.seedIndex);
    assert.equal(record.split, "heldOut");
    assert.equal(record.openingVersion, EXPERIMENT_OPENING_VERSION);
  }
  assert.equal(unwritten.size, 0);
}

function gateConfig({ baseline, candidate }: Matchup) {
  return {
    baseline,
    candidate,
    kind: "superior",
    marginElo: 0,
    minFinishedUnits: PAIRS,
    maxCandidateAbortRate: 0,
    level: LEVEL,
    bootstrap: BOOTSTRAP,
  } as const;
}

function searchDriver(scriptId: Script, hooks: SearchHooks): LadderSideDriver {
  return {
    kind: "snapshot",
    scriptId,
    recipientObservation: true,
    plan(snapshot, context) {
      return { actions: select(snapshot, context, hooks).selected };
    },
  };
}

function timed(base: LadderSideDriver, elapsed: number[]): LadderSideDriver {
  assert(base.kind === "snapshot");
  return {
    ...base,
    async plan(snapshot, context) {
      const start = performance.now();
      const result = await base.plan(snapshot, context);
      elapsed.push(performance.now() - start);
      return result;
    },
  };
}

function timing(elapsed: readonly number[]) {
  const sorted = [...elapsed].sort((a, b) => a - b);
  return {
    calls: sorted.length,
    meanMs: sorted.length ? sorted.reduce((sum, next) => sum + next, 0) / sorted.length : null,
    p95Ms: sorted[Math.ceil(0.95 * sorted.length) - 1] ?? null,
  };
}

function scoreCounts(records: readonly LadderGameRecord[], candidate: Script) {
  const counts = { wins: 0, draws: 0, losses: 0, aborts: 0, fallbacks: 0 };
  for (const record of records) {
    if (record.status === "aborted") {
      counts.aborts++;
      continue;
    }
    if (record.usedFallback) {
      counts.fallbacks++;
      continue;
    }
    assert(record.outcome);
    const { winner } = record.outcome;
    if (winner === null) counts.draws++;
    else if ((winner === record.colourOfA ? record.a : record.b) === candidate) counts.wins++;
    else counts.losses++;
  }
  return counts;
}

async function inspectInputs() {
  const files = [
    "three-way-ladder.ts", "three-way-replay.ts", "panel.ts", "staged-plans.ts", "search-distillation.ts", "learned-value.ts",
    "../search.ts", "../ranker.ts", "../../../packages/contracts/src/game-session.ts",
    "../../../packages/runtime/src/ladder/runner.ts", "../../../packages/runtime/src/ladder/schedule.ts",
    "../../../packages/runtime/src/ladder/gate.ts", "../../../packages/runtime/src/ladder/rating.ts",
  ];
  return Promise.all(files.map(async (file) => ({ file, sha256: hash(await Bun.file(new URL(file, import.meta.url)).text()) })));
}

async function playGroup(
  { matchup, units }: TrialGroup,
  openings: ReadonlyMap<number, PanelOpening>,
  entrants: Readonly<Record<Script, LadderSideDriver>>,
  destination: string,
  runTag: string,
) {
  const baselineMs: number[] = [];
  const candidateMs: number[] = [];
  const scripts = {
    [matchup.baseline]: timed(entrants[matchup.baseline], baselineMs),
    [matchup.candidate]: timed(entrants[matchup.candidate], candidateMs),
  };
  const records: LadderGameRecord[] = [];
  const replays: ThreeWayReviewGame[] = [];
  const replayIndex: { recordId: string; replayId: string; historyTailDigest: string | null }[] = [];
  const started = performance.now();
  for (const [index, unit] of units.entries()) {
    const entry = openings.get(unit.seed.seedIndex);
    assert(entry);
    for (const half of [0, 1] as const) {
      const startedAt = new Date().toISOString();
      const steps: LadderReplayStep[] = [];
      const record = await runLadderGame(unit, half, {
        scripts,
        openingSource: {
          version: EXPERIMENT_OPENING_VERSION,
          load(seedIndex) {
            assert.equal(seedIndex, entry.seedIndex);
            return structuredClone(entry.opening);
          },
        },
        provenance: matchup.candidate === ML_SCRIPT_ID ? { modelId: FROZEN_ML.modelId } : undefined,
        onReplayStep(step) {
          steps.push(step);
        },
      });
      records.push(record);
      if (record.status === "finished") {
        const game = buildThreeWayReplay(record, steps, {
          id: `${runTag}-${matchup.id}-s${record.seedIndex}-${record.colourOfA}`,
          startedAt,
          endedAt: new Date().toISOString(),
          perspectiveScriptId: matchup.candidate,
        });
        replays.push(game);
        replayIndex.push({ recordId: record.recordId, replayId: game.id, historyTailDigest: record.integrity.historyTailDigest });
      }
    }
    if ((index + 1) % 10 === 0) console.log(`${matchup.id}: ${index + 1}/${units.length} opening pairs complete`);
  }
  verifyThreeWayPairing(units, records);
  const counts = scoreCounts(records, matchup.candidate);
  assert.equal(replays.length + counts.aborts, records.length);
  const filenames = {
    records: `${matchup.id}.records.jsonl`,
    replays: `${matchup.id}.review.json`,
    result: `${matchup.id}.result.json`,
  };
  const recordsText = records.map((record) => JSON.stringify(record)).join("\n") + "\n";
  const replaysText = encodeThreeWayReviewExport(replays);
  await Bun.write(join(destination, filenames.records), recordsText);
  await Bun.write(join(destination, filenames.replays), replaysText);
  const result = {
    matchup,
    counts,
    gate: gate(records, gateConfig(matchup)),
    timing: { baseline: timing(baselineMs), candidate: timing(candidateMs), wallMs: performance.now() - started },
    replayIndex,
    records: { file: filenames.records, sha256: hash(recordsText) },
    replays: { file: filenames.replays, sha256: hash(replaysText), count: replays.length },
  };
  await Bun.write(join(destination, filenames.result), json(result));
  console.log(json({ matchup: matchup.id, counts, elo: result.gate.statistic, ci: result.gate.ci, gate: result.gate.decision }));
  return { records, result };
}

async function main() {
  assert.equal(Bun.argv.length, 2, "Usage: pnpm ladder:three-way");
  const panel = threeWayOpenings();
  const groups = scheduleThreeWay(panel.openings);
  const revision = Bun.spawnSync({
    cmd: ["git", "rev-parse", "HEAD"],
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
  });
  assert(revision.success, "Cannot identify the engine revision");
  const staged = prepareStaged();
  const learned = await prepareDistilled();
  assert.equal(learned.modelId, FROZEN_ML.modelId, "Confirmed ML bundle digest changed");
  const declaration = {
    version: "chess-coach.ml-three-way-ladder.v1",
    engineBaseCommit: revision.stdout.toString().trim(),
    sources: await inspectInputs(),
    model: FROZEN_ML,
    entrants: SCRIPTS,
    staged: staged.evidence,
    learned: learned.evidence,
    panel: {
      settings: THREE_WAY_OPENING_SETTINGS,
      priorIdentityCount: panel.priorIdentityCount,
      skipped: panel.skipped,
      openings: panel.openings.map(({ identity, seedIndex, opening }) => ({
        identity,
        seedIndex,
        prologueWindows: opening.prologueWindows,
        historyTailDigest: opening.session.history.at(-1),
      })),
    },
    matchups: groups.map(({ matchup, units }) => ({ matchup, gate: gateConfig(matchup), units })),
  };
  const root = fileURLToPath(new URL("./receipts", import.meta.url));
  mkdirSync(root, { recursive: true });
  const destination = mkdtempSync(join(root, "three-way-"));
  const predeclaration = json(declaration);
  const predeclarationSha256 = hash(predeclaration);
  await Bun.write(join(destination, "predeclaration.json"), predeclaration);
  console.log(`Three-way ladder predeclared ${predeclarationSha256} in ${destination}`);

  const bySeed = new Map(panel.openings.map((entry) => [entry.seedIndex, entry]));
  const entrants = {
    [STRATEGIC_SCRIPT_ID]: strategicDriver,
    [STAGED_SCRIPT_ID]: searchDriver(STAGED_SCRIPT_ID, staged),
    [ML_SCRIPT_ID]: searchDriver(ML_SCRIPT_ID, learned),
  };
  const allRecords: LadderGameRecord[] = [];
  const results: Awaited<ReturnType<typeof playGroup>>["result"][] = [];
  for (const group of groups) {
    const { records, result } = await playGroup(group, bySeed, entrants, destination, basename(destination));
    allRecords.push(...records);
    results.push(result);
  }
  assert.equal(allRecords.length, PAIRS * THREE_WAY_MATCHUPS.length * 2);
  const ratings = rate(allRecords, { anchor: STRATEGIC_SCRIPT_ID, bootstrap: 1 });
  const summary = {
    version: declaration.version,
    predeclarationSha256,
    openingCount: PAIRS,
    gameCount: allRecords.length,
    finishes: allRecords.filter(({ status }) => status === "finished").length,
    aborts: ratings.excluded.abortedGames,
    eloPointEstimates: ratings.entries.map(({ script, elo, games, wins, draws, losses }) => ({ script, elo, games, wins, draws, losses })),
    matchups: results.map(({ matchup, counts, gate, timing, replays }) => ({ matchup, counts, gate, timing, replays })),
    finalSettings: { staged: staged.evidence, learned: learned.evidence },
  };
  await Bun.write(join(destination, "summary.json"), json(summary));
  console.log(json({
    destination,
    games: summary.gameCount,
    eloPointEstimates: summary.eloPointEstimates,
    matchups: summary.matchups.map(({ matchup, counts, gate }) => ({ matchup: matchup.id, counts, elo: gate.statistic, ci: gate.ci, gate: gate.decision })),
  }));
}

if (import.meta.main) await main();
