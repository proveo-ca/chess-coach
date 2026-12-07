// SPEC: _spec/ml-value-curve.puml
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { LadderSideDriver } from "../../../packages/runtime/src/ladder/drivers";
import { gate } from "../../../packages/runtime/src/ladder/gate";
import { EXPERIMENT_OPENING_VERSION } from "../../../packages/runtime/src/ladder/openings";
import { runSchedule, type LadderGameRecord } from "../../../packages/runtime/src/ladder/runner";
import { schedule } from "../../../packages/runtime/src/ladder/schedule";
import { mulberry32 } from "../../../packages/starchess-core/src/index";
import { select, type SearchEvaluator, type SearchProposer } from "../search";
import { collectValueGames, fitLearnedValue } from "./learned-value";
import { valueCurveOpenings, VALUE_CURVE_OPENING_SETTINGS, type PanelOpening } from "./panel";
import { prepareDistilledPolicy } from "./search-distillation";

const CONTROL = "value-curve-heuristic";
const BUDGETS = [
  { openings: 12, games: 18 },
  { openings: 48, games: 72 },
  { openings: 144, games: 216 },
] as const;
const PAIRS = 32;
const BOOTSTRAP = 6000;
const LEVEL = 0.95;
const FAMILY_LEVEL = 1 - (1 - LEVEL) / BUDGETS.length;
const SCALE_RESAMPLE_SEED = 601752;
const POLICY_ID = "4d6b6d1ed1058c83902ba981cc0539892e4545be0e82bd4ecfc41075fe948f90";
const SMALL_VALUE_ID = "08c95d7ec9bf0b7f0fd6688360ec7d3d0355eff64d863342c1f9c1453deea1e6";

type PairScore = { seedIndex: number; score: number };

const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

function describeOpening({ seedIndex, identity, opening }: PanelOpening) {
  return {
    seedIndex,
    identity,
    prologueWindows: opening.prologueWindows,
    historyTailDigest: opening.session.history.at(-1),
  };
}

async function sourceIdentities() {
  const files = [
    "value-curve.ts", "panel.ts", "search-distillation.ts", "learned-value.ts", "../search.ts", "../ranker.ts",
    "../../../packages/runtime/src/ladder/runner.ts",
  ];
  return Promise.all(files.map(async (file) => ({
    file,
    sha256: hash(await Bun.file(new URL(file, import.meta.url)).text()),
  })));
}

function driver(
  scriptId: string,
  propose: SearchProposer,
  elapsed: number[],
  evaluate?: SearchEvaluator,
): LadderSideDriver {
  return {
    kind: "snapshot",
    scriptId,
    recipientObservation: true,
    plan(snapshot, context) {
      const started = performance.now();
      const actions = select(snapshot, context, { propose, evaluate }).selected;
      elapsed.push(performance.now() - started);
      return { actions };
    },
  };
}

function timing(elapsed: readonly number[]) {
  const sorted = [...elapsed].sort((a, b) => a - b);
  return {
    calls: sorted.length,
    meanMs: sorted.length === 0 ? null : sorted.reduce((sum, value) => sum + value, 0) / sorted.length,
    p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1] ?? null,
  };
}

function describeGames(records: readonly LadderGameRecord[], candidate: string) {
  const counts = { wins: 0, draws: 0, losses: 0, aborts: 0 };
  const bySeed = new Map<number, { score: number; colors: Set<string> }>();
  const games = records.map((record) => {
    const colour = record.a === candidate ? record.colourOfA : record.colourOfA === "w" ? "b" : "w";
    const outcome = record.status === "aborted" || record.usedFallback ? "aborts"
      : record.outcome?.draw ? "draws" : record.outcome?.winner === colour ? "wins" : "losses";
    counts[outcome]++;
    if (outcome !== "aborts") {
      const pair = bySeed.get(record.seedIndex) ?? { score: 0, colors: new Set<string>() };
      assert(!pair.colors.has(colour), "Repeated color within an opening pair");
      pair.colors.add(colour);
      pair.score += outcome === "wins" ? 1 : outcome === "draws" ? 0.5 : 0;
      bySeed.set(record.seedIndex, pair);
    }
    return {
      seedIndex: record.seedIndex,
      colour,
      outcome,
      turns: record.turns,
      abort: record.abort,
      historyTailDigest: record.integrity.historyTailDigest,
    };
  });
  const pairScores = [...bySeed].flatMap(([seedIndex, pair]) =>
    pair.colors.size === 2 ? [{ seedIndex, score: pair.score / 2 }] : []);
  return { counts, games, pairScores };
}

export function pairedScaleContrast(small: readonly PairScore[], large: readonly PairScore[]) {
  const smallBySeed = new Map(small.map(({ seedIndex, score }) => [seedIndex, score]));
  const largeBySeed = new Map(large.map(({ seedIndex, score }) => [seedIndex, score]));
  assert.equal(smallBySeed.size, small.length);
  assert.equal(largeBySeed.size, large.length);
  const differences = [...smallBySeed.keys()].sort((a, b) => a - b).flatMap((seed) => {
    const larger = largeBySeed.get(seed);
    return larger === undefined ? [] : [larger - smallBySeed.get(seed)!];
  });
  const completeSharedPairs = differences.length;
  if (completeSharedPairs === 0) return { completeSharedPairs, scoreDelta: null, ci: null };

  const rng = mulberry32(SCALE_RESAMPLE_SEED);
  const values = Array.from({ length: BOOTSTRAP }, () => {
    let sum = 0;
    for (let i = 0; i < completeSharedPairs; i++) {
      sum += differences[Math.floor(rng() * completeSharedPairs)]!;
    }
    return sum / completeSharedPairs;
  }).sort((a, b) => a - b);
  const alpha = (1 - LEVEL) / 2;
  return {
    completeSharedPairs,
    scoreDelta: differences.reduce((sum, difference) => sum + difference, 0) / completeSharedPairs,
    ci: [values[Math.floor(alpha * values.length)]!, values[Math.ceil((1 - alpha) * values.length) - 1]!] as const,
  };
}

async function runArm(
  heldOut: readonly PanelOpening[],
  propose: SearchProposer,
  fit: ReturnType<typeof fitLearnedValue>,
  budget: (typeof BUDGETS)[number],
) {
  const candidate = `value-curve-learned-${budget.games}`;
  const baselineMs: number[] = [];
  const candidateMs: number[] = [];
  const bySeed = new Map(heldOut.map(({ seedIndex, opening }) => [seedIndex, opening]));
  const ladder = schedule([CONTROL, candidate], {
    games: PAIRS,
    seeds: heldOut.map(({ seedIndex }) => ({ seedIndex, split: "heldOut" })),
  });
  ladder.units = ladder.units.map((unit) => ({ ...unit, unitId: `value-curve:${unit.seed.seedIndex}` }));
  const games = await runSchedule(ladder, {
    scripts: {
      [CONTROL]: driver(CONTROL, propose, baselineMs),
      [candidate]: driver(candidate, propose, candidateMs, fit.evaluate),
    },
    openingSource: {
      version: EXPERIMENT_OPENING_VERSION,
      load(seedIndex) {
        const opening = bySeed.get(seedIndex);
        assert(opening);
        return structuredClone(opening);
      },
    },
    provenance: { modelId: hash(JSON.stringify([POLICY_ID, fit.modelId])) },
  });
  const config = {
    baseline: CONTROL,
    candidate,
    kind: "superior",
    marginElo: 0,
    minFinishedUnits: PAIRS,
    maxCandidateAbortRate: 0,
    bootstrap: BOOTSTRAP,
  } as const;
  return {
    budget,
    modelId: fit.modelId,
    ...describeGames(games, candidate),
    gate: gate(games, { ...config, level: FAMILY_LEVEL }),
    descriptiveCi95: gate(games, { ...config, level: LEVEL }).ci,
    timing: { baseline: timing(baselineMs), candidate: timing(candidateMs) },
  };
}

async function main() {
  const { training, heldOut } = valueCurveOpenings();
  assert.equal(training.length, BUDGETS.at(-1)!.openings);
  assert.equal(heldOut.length, PAIRS);
  assert.equal(new Set([...training, ...heldOut].map(({ identity }) => identity)).size, training.length + heldOut.length);
  const revision = Bun.spawnSync({
    cmd: ["git", "rev-parse", "HEAD"],
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
  });
  assert(revision.success);
  const predeclaration = {
    version: "chess-coach.ml-value-curve.v1",
    engineBaseCommit: revision.stdout.toString().trim(),
    sources: await sourceIdentities(),
    policyId: POLICY_ID,
    expectedSmallValueId: SMALL_VALUE_ID,
    budgets: BUDGETS,
    uniqueOpeningSettings: VALUE_CURVE_OPENING_SETTINGS,
    trainingOpenings: training.map(describeOpening),
    heldOutOpenings: heldOut.map(describeOpening),
    openingBlock: { heuristicSearchSelfPlay: 6, heuristicSearchVsStrategicPaired: 6 },
    comparison: {
      level: FAMILY_LEVEL,
      bootstrap: BOOTSTRAP,
      minFinishedUnits: PAIRS,
      marginElo: 0,
      maxCandidateAbortRate: 0,
      scaleContrast: { smallGames: 18, largeGames: 216, level: LEVEL, seed: SCALE_RESAMPLE_SEED },
    },
  };
  const evidenceRoot = fileURLToPath(new URL("./receipts", import.meta.url));
  mkdirSync(evidenceRoot, { recursive: true });
  const destination = mkdtempSync(join(evidenceRoot, "value-curve-"));
  const declarationText = json(predeclaration);
  const predeclarationSha256 = hash(declarationText);
  await Bun.write(join(destination, "predeclaration.json"), declarationText);
  console.log(`Value curve predeclared ${predeclarationSha256} in ${destination}`);

  const policy = await prepareDistilledPolicy();
  assert.equal(policy.policyId, POLICY_ID, "Frozen policy digest differs from the confirmed bundle");
  await Bun.write(join(destination, "policy.json"), json({ policyId: policy.policyId, evidence: policy.evidence }));
  const corpus = await collectValueGames(training, {
    onBlock: ({ openings, games }) => console.log(`Collected ${games} games from ${openings} training openings`),
  });
  assert.equal(corpus.length, BUDGETS.at(-1)!.games);
  const fits = BUDGETS.map((budget) => fitLearnedValue(corpus.slice(0, budget.games)));
  assert.equal(fits[0]!.modelId, SMALL_VALUE_ID, "Small fit differs from the confirmed value evaluator");
  await Bun.write(join(destination, "models.json"), json(fits.map((fit, index) => ({
    budget: BUDGETS[index],
    modelId: fit.modelId,
    evidence: fit.evidence,
  }))));

  const results: Awaited<ReturnType<typeof runArm>>[] = [];
  for (const [index, budget] of BUDGETS.entries()) {
    const result = await runArm(heldOut, policy.propose, fits[index]!, budget);
    await Bun.write(join(destination, `games-${budget.games}.json`), json(result));
    console.log(json({ budget, counts: result.counts, gate: result.gate }));
    results.push(result);
  }
  const scale = pairedScaleContrast(results[0]!.pairScores, results.at(-1)!.pairScores);
  const summary = {
    predeclarationSha256,
    policyId: policy.policyId,
    comparisons: results.map(({ budget, modelId, counts, gate, timing, descriptiveCi95 }) =>
      ({ budget, modelId, counts, gate, timing, descriptiveCi95 })),
    scale,
    scaleConfirmed: scale.completeSharedPairs === PAIRS && scale.ci !== null && scale.ci[0] > 0,
  };
  await Bun.write(join(destination, "summary.json"), json(summary));
  console.log(json(summary));
}

if (import.meta.main) await main();
