// SPEC: _spec/ml-architecture-pilot.puml
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { FEATURES, FEATURE_VERSION, STATE_FEATURES, encodeFeatures, enumerateCandidates } from "../../packages/policy/src/index";
import { harvestBcWindows, type BcWindow } from "../../packages/runtime/src/ladder/bc-campaign";
import { injectedCandidateRow } from "../../packages/runtime/src/ladder/candidate-row";
import { planKey } from "../../packages/runtime/src/ladder/plan-key";

export const rankerTrainingSettings = Object.freeze({
  epochs: 8,
  learningRate: 0.05,
  hidden: 32,
  initSeed: 91671,
  shuffleSeed: 75797,
});
const settings = {
  trainSeeds: Array.from({ length: 12 }, (_, index) => 500 + index),
  heldOutSeeds: Array.from({ length: 8 }, (_, index) => 600 + index),
  robustnessSeeds: Array.from({ length: 10 }, (_, index) => 610 + index),
  windowsPerGame: 10,
  robustnessWindowsPerGame: 16,
  ...rankerTrainingSettings,
  bootstrapSeed: 2161,
  bootstrapIterations: 2000,
};
const ACTION_FEATURES = FEATURES - STATE_FEATURES;
const HIDDEN = settings.hidden;

type Sparse = { columns: number[]; values: number[] };
type RankingInput = {
  state: Sparse;
  actions: Sparse[];
};
type RankingWindow = RankingInput & {
  seed: number;
  keys: string[];
  teacher: number;
  teacherInjected: boolean;
};

function random(seed: number) {
  return () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 0x1_0000_0000;
  };
}

function sparse(values: Float64Array): Sparse {
  const columns: number[] = [];
  const active: number[] = [];
  for (let i = 0; i < values.length; i++) {
    const value = values[i]!;
    if (value === 0) continue;
    columns.push(i);
    active.push(value);
  }
  return { columns, values: active };
}

export function encodeRankingInput(observationJson: string, rows: readonly string[]): RankingInput {
  const batch = encodeFeatures(observationJson, rows);
  return {
    state: sparse(batch.values.subarray(0, STATE_FEATURES)),
    actions: rows.map((_, row) => sparse(batch.values.subarray(row * FEATURES + STATE_FEATURES, (row + 1) * FEATURES))),
  };
}

function buildWindow(window: BcWindow): RankingWindow {
  const enumerated = enumerateCandidates(window.observationJson).candidates;
  const keys = enumerated.map(candidate => planKey(candidate.actions));
  const rows = enumerated.map(candidate => JSON.stringify(candidate));
  let teacher = keys.indexOf(window.teacherKey);
  if (teacher === -1) {
    const injected = injectedCandidateRow(window.teacherActions, window.side);
    if (!injected || injected.key !== window.teacherKey) throw new Error("Teacher plan cannot be injected");
    teacher = rows.length;
    keys.push(injected.key);
    rows.push(injected.row);
  }
  if (new Set(keys).size !== keys.length) throw new Error("Duplicate candidate keys");
  return {
    ...encodeRankingInput(window.observationJson, rows),
    seed: window.seedIndex,
    keys,
    teacher,
    teacherInjected: teacher >= enumerated.length,
  };
}

function weights(inputs: number, rng: () => number, limit: number): Float64Array {
  return Float64Array.from({ length: inputs * HIDDEN }, () => (2 * rng() - 1) * limit);
}

function accumulate(target: Float64Array, input: Sparse, vector: Float64Array, start: number, scale: number): void {
  for (let i = 0; i < input.columns.length; i++) {
    const offset = input.columns[i]! * HIDDEN;
    const value = input.values[i]! * scale;
    for (let k = 0; k < HIDDEN; k++) target[offset + k]! += value * vector[start + k]!;
  }
}

function project(target: Float64Array, start: number, input: Sparse, matrix: Float64Array): void {
  for (let i = 0; i < input.columns.length; i++) {
    const offset = input.columns[i]! * HIDDEN;
    const value = input.values[i]!;
    for (let k = 0; k < HIDDEN; k++) target[start + k]! += value * matrix[offset + k]!;
  }
}

type ModelKind = "legacy-mlp" | "split-encoders" | "action-only";

export class Ranker {
  readonly stateWeights: Float64Array;
  readonly actionWeights: Float64Array;
  readonly output = new Float64Array(HIDDEN);
  readonly bias = new Float64Array(HIDDEN);

  constructor(readonly kind: ModelKind) {
    const rng = random(settings.initSeed);
    const legacy = kind === "legacy-mlp";
    const legacyLimit = Math.sqrt(6 / (FEATURES + HIDDEN));
    this.stateWeights = legacy ? weights(STATE_FEATURES, rng, legacyLimit) : new Float64Array(STATE_FEATURES * HIDDEN);
    this.actionWeights = weights(ACTION_FEATURES, rng, legacy ? legacyLimit : Math.sqrt(6 / (ACTION_FEATURES + HIDDEN)));
  }

  forward(window: RankingInput) {
    const legacy = this.kind === "legacy-mlp";
    const state = new Float64Array(HIDDEN);
    if (this.kind !== "action-only") project(state, 0, window.state, this.stateWeights);
    if (!legacy) state.forEach((value, k) => { state[k] = Math.tanh(value); });
    const context = this.output.map((value, k) => legacy ? value : value + state[k]!);
    const rows = new Float64Array(window.actions.length * HIDDEN);
    const logits = window.actions.map((action, row) => {
      const start = row * HIDDEN;
      rows.set(this.bias, start);
      if (legacy) for (let k = 0; k < HIDDEN; k++) rows[start + k]! += state[k]!;
      project(rows, start, action, this.actionWeights);
      let score = 0;
      for (let k = 0; k < HIDDEN; k++) {
        rows[start + k] = Math.max(0, rows[start + k]!);
        score += rows[start + k]! * context[k]!;
      }
      return score;
    });
    return { state, context, rows, logits };
  }

  train(window: RankingInput & { teacher: number }): number {
    const { state, context, rows, logits } = this.forward(window);
    const peak = Math.max(...logits);
    const probabilities = logits.map(value => Math.exp(value - peak));
    const sum = probabilities.reduce((total, value) => total + value, 0);
    const legacy = this.kind === "legacy-mlp";
    const outputGradient = new Float64Array(HIDDEN);
    const biasGradient = new Float64Array(HIDDEN);
    const rowGradient = new Float64Array(HIDDEN);
    const step = -settings.learningRate;
    for (let row = 0; row < rows.length / HIDDEN; row++) {
      const start = row * HIDDEN;
      const error = probabilities[row]! / sum - Number(row === window.teacher);
      for (let k = 0; k < HIDDEN; k++) {
        const activation = rows[start + k]!;
        outputGradient[k]! += error * activation;
        rowGradient[k] = activation > 0 ? error * context[k]! : 0;
        biasGradient[k]! += rowGradient[k]!;
      }
      accumulate(this.actionWeights, window.actions[row]!, rowGradient, 0, step);
    }
    if (legacy) {
      accumulate(this.stateWeights, window.state, biasGradient, 0, step);
    } else if (this.kind === "split-encoders") {
      for (let k = 0; k < HIDDEN; k++) rowGradient[k] = outputGradient[k]! * (1 - state[k]! ** 2);
      accumulate(this.stateWeights, window.state, rowGradient, 0, step);
    }
    for (let k = 0; k < HIDDEN; k++) {
      this.output[k]! += step * outputGradient[k]!;
      this.bias[k]! += step * biasGradient[k]!;
    }
    return peak + Math.log(sum) - logits[window.teacher]!;
  }
}

export function verifyGradient(kind: ModelKind, window: RankingInput & { teacher: number }): number {
  const model = new Ranker(kind);
  model.train(window);
  model.train(window);
  const blocks = [model.output, model.bias, model.actionWeights];
  if (kind !== "action-only") blocks.push(model.stateWeights);
  const before = blocks.map(block => block.slice());
  model.train(window);
  const checkpoints = blocks.map((block, index) => {
    const baseline = before[index]!;
    let parameter = 0;
    for (let k = 1; k < block.length; k++) {
      if (Math.abs(block[k]! - baseline[k]!) > Math.abs(block[parameter]! - baseline[parameter]!)) parameter = k;
    }
    const analytic = (baseline[parameter]! - block[parameter]!) / settings.learningRate;
    block.set(baseline);
    return { block, parameter, analytic };
  });
  const loss = () => {
    const { logits } = model.forward(window);
    const max = Math.max(...logits);
    const sum = logits.reduce((total, logit) => total + Math.exp(logit - max), 0);
    return max + Math.log(sum) - logits[window.teacher]!;
  };
  const epsilon = 1e-6;
  return Math.max(...checkpoints.map(({ block, parameter, analytic }) => {
    const original = block[parameter]!;
    block[parameter] = original + epsilon;
    const high = loss();
    block[parameter] = original - epsilon;
    const low = loss();
    block[parameter] = original;
    const difference = Math.abs(analytic - (high - low) / (2 * epsilon));
    if (difference > 1e-6) throw new Error(`Gradient mismatch: ${kind} ${difference}`);
    return difference;
  }));
}

function metrics(ranks: readonly number[]) {
  const count = ranks.length;
  if (count === 0) throw new Error("Expected at least one measured ranking");
  return {
    count,
    top1: ranks.filter(rank => rank === 1).length / count,
    top5: ranks.filter(rank => rank <= 5).length / count,
    mrr: ranks.reduce((sum, rank) => sum + 1 / rank, 0) / count,
  };
}

function evaluate(model: Ranker, windows: readonly RankingWindow[]) {
  const bySeed = new Map<number, number[]>();
  const enumerated: number[] = [];
  const injected: number[] = [];
  for (const window of windows) {
    const { logits } = model.forward(window);
    if (logits.some(value => !Number.isFinite(value))) throw new Error("Non-finite logit");
    const teacherLogit = logits[window.teacher]!;
    const teacherKey = window.keys[window.teacher]!;
    const rank = 1 + logits.reduce((better, value, index) => better + Number(
      value > teacherLogit || (value === teacherLogit && window.keys[index]! < teacherKey),
    ), 0);
    const ranks = bySeed.get(window.seed) ?? [];
    ranks.push(rank);
    bySeed.set(window.seed, ranks);
    (window.teacherInjected ? injected : enumerated).push(rank);
  }
  return {
    total: metrics([...bySeed.values()].flat()),
    bySeed: Object.fromEntries([...bySeed].map(([seed, ranks]) => [seed, metrics(ranks)])),
    teacherEnumerated: enumerated.length === 0 ? null : metrics(enumerated),
    teacherInjected: injected.length === 0 ? null : metrics(injected),
  };
}

function pairedIntervals(split: ReturnType<typeof evaluate>, legacy: ReturnType<typeof evaluate>) {
  const seeds = Object.keys(split.bySeed);
  const rng = random(settings.bootstrapSeed);
  const samples = Array.from({ length: settings.bootstrapIterations }, () =>
    seeds.map(() => seeds[Math.floor(rng() * seeds.length)]!));
  const intervals = (["top1", "top5", "mrr"] as const).map(metric => {
    const differences = samples.map(sample => {
      let delta = 0;
      let total = 0;
      for (const seed of sample) {
        const variant = split.bySeed[seed]!;
        delta += (variant[metric] - legacy.bySeed[seed]![metric]) * variant.count;
        total += variant.count;
      }
      return delta / total;
    }).sort((a, b) => a - b);
    return [metric, {
      delta: split.total[metric] - legacy.total[metric],
      ci95: [differences[Math.floor(differences.length * 0.025)], differences[Math.ceil(differences.length * 0.975) - 1]],
    }];
  });
  return { seedClusters: seeds.length, intervals: Object.fromEntries(intervals) };
}

function uniqueObservations(windows: readonly BcWindow[], excluded: ReadonlySet<string>): BcWindow[] {
  const seen = new Set(excluded);
  return windows.filter(({ observationJson }) => {
    if (seen.has(observationJson)) return false;
    seen.add(observationJson);
    return true;
  });
}

export function epochOrders(size: number): number[][] {
  const rng = random(settings.shuffleSeed);
  return Array.from({ length: settings.epochs }, () => {
    const indices = Array.from({ length: size }, (_, index) => index);
    for (let i = size - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [indices[i], indices[j]] = [indices[j]!, indices[i]!];
    }
    return indices;
  });
}

if (import.meta.main) {
  const started = performance.now();
  const trainCorpus = await harvestBcWindows({ seeds: settings.trainSeeds, units: 1, maxWindows: settings.windowsPerGame });
  const heldOutCorpus = await harvestBcWindows({ seeds: settings.heldOutSeeds, units: 1, maxWindows: settings.windowsPerGame });
  const robustnessCorpus = await harvestBcWindows({
    seeds: settings.robustnessSeeds, units: 1, maxWindows: settings.robustnessWindowsPerGame,
  });
  const trainObservations = new Set(trainCorpus.windows.map(window => window.observationJson));
  const heldOutCrossSplit = heldOutCorpus.windows.filter(window => !trainObservations.has(window.observationJson));
  const heldOutWindows = uniqueObservations(heldOutCrossSplit, trainObservations);
  const robustnessWindows = uniqueObservations(robustnessCorpus.windows, new Set([
    ...trainObservations, ...heldOutCorpus.windows.map(window => window.observationJson),
  ]));
  const train = trainCorpus.windows.map(buildWindow);
  const heldOutRaw = heldOutCrossSplit.map(buildWindow);
  const selected = new Set(heldOutWindows);
  const heldOut = heldOutRaw.filter((_, index) => selected.has(heldOutCrossSplit[index]!));
  const robustness = robustnessWindows.map(buildWindow);
  if (train.length === 0 || heldOut.length === 0 || robustness.length === 0) throw new Error("Empty corpus split");
  const orders = epochOrders(train.length);
  function trainAndEvaluate(kind: ModelKind) {
    const model = new Ranker(kind);
    const untrained = { heldOut: evaluate(model, heldOut), robustness: evaluate(model, robustness) };
    const gradientMaxAbsoluteError = verifyGradient(kind, train[0]!);
    const epochCrossEntropy = orders.map(order => order.reduce((sum, index) => sum + model.train(train[index]!), 0) / order.length);
    return {
      kind,
      untrained,
      gradientMaxAbsoluteError,
      epochCrossEntropy,
      training: evaluate(model, train),
      heldOut: evaluate(model, heldOut),
      heldOutIncludingWithinCohortDuplicates: evaluate(model, heldOutRaw),
      robustness: evaluate(model, robustness),
    };
  }
  const legacy = trainAndEvaluate("legacy-mlp");
  const split = trainAndEvaluate("split-encoders");
  const actionOnly = trainAndEvaluate("action-only");
  const results = [legacy, split, actionOnly];
  const fingerprint = createHash("sha256");
  for (const { observationJson, seedIndex, window, side, teacherKey } of [...trainCorpus.windows, ...heldOutCrossSplit, ...robustnessWindows]) {
    fingerprint.update(JSON.stringify([seedIndex, window, side, observationJson, teacherKey]) + "\n");
  }
  for (const { keys } of [...train, ...heldOutRaw, ...robustness]) fingerprint.update(JSON.stringify(keys) + "\n");
  const historical = JSON.parse(readFileSync(new URL("../../artifacts/ladder/bc-pilot/summary.json", import.meta.url), "utf8"));
  const checkpoint = new URL("../../artifacts/ladder/bc-pilot/checkpoint/model.bpk", import.meta.url);
  const receipt = {
    settings,
    featureVersion: FEATURE_VERSION,
    corpusSha256: fingerprint.digest("hex"),
    train: trainCorpus.report,
    heldOut: {
      corpus: heldOutCorpus.report,
      trainingOverlapsExcluded: heldOutCorpus.windows.length - heldOutRaw.length,
      internalDuplicatesExcluded: heldOutRaw.length - heldOut.length,
    },
    robustness: { corpus: robustnessCorpus.report, overlapsAndDuplicatesExcluded: robustnessCorpus.windows.length - robustness.length },
    meanCandidates: [...train, ...heldOut].reduce((sum, window) => sum + window.keys.length, 0) / (train.length + heldOut.length),
    historicalCampaign: {
      p1: historical.p1,
      trainedEloDiff: historical.trainedEloDiff,
      expectedCheckpointPresent: existsSync(checkpoint),
      directRescore: false,
      comparison: "Different corpus and training schedule. The controlled legacy baseline is a fresh architecture reproduction.",
    },
    splitMinusLegacyPairedSeedBootstrap: {
      heldOut: pairedIntervals(split.heldOut, legacy.heldOut),
      robustness: pairedIntervals(split.robustness, legacy.robustness),
    },
    results,
    elapsedMs: Math.round(performance.now() - started),
  };
  writeFileSync(new URL("./ranker.json", import.meta.url), JSON.stringify(receipt, null, 2) + "\n");
  console.log(JSON.stringify(results.map(({ kind, heldOut, robustness }) => ({
    kind, heldOut: heldOut.total, robustness: robustness.total,
  })), null, 2));
}
