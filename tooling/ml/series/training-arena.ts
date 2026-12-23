// SPEC: _spec/ml-architecture-series.puml, _spec/ml-cc-tracking.puml
import { strict as assert } from "node:assert";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LadderSideDriver } from "../../../packages/runtime/src/ladder/drivers";
import { gate } from "../../../packages/runtime/src/ladder/gate";
import { EXPERIMENT_OPENING_VERSION } from "../../../packages/runtime/src/ladder/openings";
import type { LadderGameRecord } from "../../../packages/runtime/src/ladder/runner";
import { schedule, type PairedUnit } from "../../../packages/runtime/src/ladder/schedule";
import { formatScFen, mulberry32, normalizeSnapGas } from "../../../packages/starchess-core/src";
import { loadFrozenModel, planMl, TUTORIAL_PLANNING_PROFILE, type FrozenMlModel } from "../../../packages/starchess-ml/src";
import { runMlLadderGame } from "./ml-cc-session";
import { tryTutorialOpeningForSeed, type PanelOpening } from "./panel";
import { withPlanningDeadline } from "./stockfish-gate";
import { verifyThreeWayPairing } from "./three-way-ladder";

const baseline = "baseline-frozen";
const candidate = "candidate-trained";
const budgetMs = 500;
const criterion = {
  baseline, candidate, kind: "superior", marginElo: 0, minFinishedUnits: 20,
  maxCandidateAbortRate: 0, level: 0.95, bootstrap: 6000,
} as const;

function driver(scriptId: string, model: FrozenMlModel, seed: number, elapsed?: number[]): LadderSideDriver {
  return {
    scriptId, kind: "snapshot", recipientObservation: true,
    async plan(snapshot, context) {
      const start = performance.now();
      try {
        const settings = { ...context, rng: mulberry32(seed ^ snapshot.turn) };
        return await withPlanningDeadline(context.side, budgetMs, () => ({
          actions: planMl(snapshot, settings, model, TUTORIAL_PLANNING_PROFILE),
        }));
      } finally {
        elapsed?.push(performance.now() - start);
      }
    },
  };
}

export function summarizeTrainingArena(units: readonly PairedUnit[], records: readonly LadderGameRecord[]) {
  verifyThreeWayPairing(units, records);
  assert(units.length && units.every(unit => unit.a === baseline && unit.b === candidate));
  const counts = { pairs: units.length, wins: 0, draws: 0, losses: 0, aborts: 0, fallbacks: 0 };
  for (const record of records) {
    if (record.usedFallback) counts.fallbacks++;
    if (record.status === "aborted") counts.aborts++;
    if (!record.outcome || record.usedFallback) continue;
    if (record.outcome.draw) counts.draws++;
    else if (record.outcome.winner === record.colourOfA) counts.losses++;
    else counts.wins++;
  }
  if (counts.aborts || counts.fallbacks) {
    return { ...counts, elo: null, ci: null, decision: "inconclusive" as const };
  }
  const result = gate(records, criterion);
  return { ...counts, elo: result.statistic, ci: result.ci, decision: result.decision };
}

export async function runTrainingArena(
  model: FrozenMlModel,
  pairs: number,
  excludedPositions: ReadonlySet<string>,
  outputDir: string,
  progress: (finishedPairs: number) => void,
) {
  assert(Number.isSafeInteger(pairs) && pairs > 0);
  const seen = new Set(excludedPositions);
  const panel: PanelOpening[] = [];
  for (let seed = 34000; panel.length < pairs && seed < 42000; seed++) {
    const entry = tryTutorialOpeningForSeed(seed);
    if (!entry) continue;
    const position = formatScFen(normalizeSnapGas(entry.opening.session.snapshot));
    if (seen.has(position)) continue;
    seen.add(position);
    panel.push(entry);
  }
  assert.equal(panel.length, pairs, "Insufficient unique training Arena openings");
  const { units } = schedule([baseline, candidate], {
    games: pairs, seeds: panel.map(({ seedIndex }) => ({ seedIndex, split: "heldOut" })),
  });
  const frozen = loadFrozenModel();
  const manifest = {
    modelIds: { [baseline]: frozen.modelId, [candidate]: model.modelId },
    budgetMs, profile: TUTORIAL_PLANNING_PROFILE, criterion, units,
    openings: panel.map(({ seedIndex, identity }) => ({ seedIndex, identity })),
  };
  writeFileSync(join(outputDir, "arena-manifest.json"), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
  const gamePath = join(outputDir, "arena-games.jsonl");
  writeFileSync(gamePath, "", { flag: "wx" });
  const records: LadderGameRecord[] = [];
  const elapsed: number[] = [];
  for (const [index, unit] of units.entries()) {
    const { seedIndex, opening, identity } = panel[index]!;
    const seed = Number.parseInt(identity.slice(0, 8), 16);
    const config = {
      scripts: {
        [baseline]: driver(baseline, frozen, seed),
        [candidate]: driver(candidate, model, seed, elapsed),
      },
      provenance: { modelId: model.modelId },
      openingSource: {
        version: EXPERIMENT_OPENING_VERSION,
        load(requested: number) {
          assert.equal(requested, seedIndex);
          return opening;
        },
      },
    } as const;
    for (const half of [0, 1] as const) {
      const record = await runMlLadderGame(unit, half, config, [baseline, candidate]);
      appendFileSync(gamePath, JSON.stringify(record) + "\n");
      records.push(record);
    }
    progress(index + 1);
  }
  elapsed.sort((left, right) => left - right);
  const p95Ms = elapsed[Math.ceil(elapsed.length * 0.95) - 1] ?? null;
  return { ...summarizeTrainingArena(units, records), p95Ms };
}
