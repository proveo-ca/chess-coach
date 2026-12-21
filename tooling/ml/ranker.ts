// SPEC: _spec/ml-architecture-series.puml
import { FEATURES, STATE_FEATURES } from "../../packages/policy/src";
import { HIDDEN, rankerForward, type RankerWeights, type RankingInput } from "../../packages/starchess-ml/src/ranker";

export function policyBytes({ stateWeights, actionWeights, output, bias }: RankerWeights) {
  const vectors = [stateWeights, actionWeights, output, bias];
  const bytes = new Uint8Array(vectors.reduce((length, vector) => length + vector.byteLength, 0));
  const view = new DataView(bytes.buffer);
  let offset = 0;
  for (const vector of vectors) {
    for (const weight of vector) {
      view.setFloat64(offset, weight, true);
      offset += Float64Array.BYTES_PER_ELEMENT;
    }
  }
  return bytes;
}

export const rankerTrainingSettings = Object.freeze({
  epochs: 8,
  learningRate: 0.05,
  hidden: HIDDEN,
  initSeed: 91671,
  shuffleSeed: 75797,
});
const ACTION_FEATURES = FEATURES - STATE_FEATURES;

function random(seed: number) {
  return () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 0x1_0000_0000;
  };
}

function accumulate(target: Float64Array, input: RankingInput["state"], vector: Float64Array, scale: number): void {
  for (let i = 0; i < input.columns.length; i++) {
    const offset = input.columns[i]! * HIDDEN;
    const value = input.values[i]! * scale;
    for (let k = 0; k < HIDDEN; k++) target[offset + k]! += value * vector[k]!;
  }
}

export class Ranker {
  readonly stateWeights = new Float64Array(STATE_FEATURES * HIDDEN);
  readonly actionWeights: Float64Array;
  readonly output = new Float64Array(HIDDEN);
  readonly bias = new Float64Array(HIDDEN);

  constructor() {
    const rng = random(rankerTrainingSettings.initSeed);
    const limit = Math.sqrt(6 / (ACTION_FEATURES + HIDDEN));
    this.actionWeights = Float64Array.from({ length: ACTION_FEATURES * HIDDEN }, () => (2 * rng() - 1) * limit);
  }

  forward(window: RankingInput) {
    return rankerForward(this, window);
  }

  train(window: RankingInput & { teacher: number }): number {
    const { state, context, rows, logits } = this.forward(window);
    const peak = Math.max(...logits);
    const probabilities = logits.map(value => Math.exp(value - peak));
    const sum = probabilities.reduce((total, value) => total + value, 0);
    const outputGradient = new Float64Array(HIDDEN);
    const biasGradient = new Float64Array(HIDDEN);
    const rowGradient = new Float64Array(HIDDEN);
    const step = -rankerTrainingSettings.learningRate;
    for (let row = 0; row < rows.length / HIDDEN; row++) {
      const start = row * HIDDEN;
      const error = probabilities[row]! / sum - Number(row === window.teacher);
      for (let k = 0; k < HIDDEN; k++) {
        const activation = rows[start + k]!;
        outputGradient[k]! += error * activation;
        rowGradient[k] = activation > 0 ? error * context[k]! : 0;
        biasGradient[k]! += rowGradient[k]!;
      }
      accumulate(this.actionWeights, window.actions[row]!, rowGradient, step);
    }
    for (let k = 0; k < HIDDEN; k++) rowGradient[k] = outputGradient[k]! * (1 - state[k]! ** 2);
    accumulate(this.stateWeights, window.state, rowGradient, step);
    for (let k = 0; k < HIDDEN; k++) {
      this.output[k]! += step * outputGradient[k]!;
      this.bias[k]! += step * biasGradient[k]!;
    }
    return peak + Math.log(sum) - logits[window.teacher]!;
  }
}

export function verifyGradient(window: RankingInput & { teacher: number }): number {
  const model = new Ranker();
  model.train(window);
  model.train(window);
  const blocks = [model.output, model.bias, model.actionWeights, model.stateWeights];
  const before = blocks.map(block => block.slice());
  model.train(window);
  const checkpoints = blocks.map((block, index) => {
    const baseline = before[index]!;
    let parameter = 0;
    for (let k = 1; k < block.length; k++) {
      if (Math.abs(block[k]! - baseline[k]!) > Math.abs(block[parameter]! - baseline[parameter]!)) parameter = k;
    }
    const analytic = (baseline[parameter]! - block[parameter]!) / rankerTrainingSettings.learningRate;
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
    if (difference > 1e-6) throw new Error(`Gradient mismatch: ${difference}`);
    return difference;
  }));
}

export function epochOrders(size: number): number[][] {
  const rng = random(rankerTrainingSettings.shuffleSeed);
  return Array.from({ length: rankerTrainingSettings.epochs }, () => {
    const indices = Array.from({ length: size }, (_, index) => index);
    for (let i = size - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [indices[i], indices[j]] = [indices[j]!, indices[i]!];
    }
    return indices;
  });
}
