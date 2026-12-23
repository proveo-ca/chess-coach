// SPEC: _spec/ml-challenger.puml
import { evaluatePosition, COMPONENT_KEYS } from "./evaluation";
import type { SearchEvaluator } from "./search";
import { valueFeatures } from "./value";

export const CHANNELS = 19;
export const UNITS = 8;
export const VALUE_PARAMS = (CHANNELS + 2) * UNITS + 1;
export const VALUE_VERSION = "starchess.calibration.v1";
export function channels(...args: Parameters<typeof evaluatePosition>) {
  const { components } = evaluatePosition(...args);
  const scales = [1200, 2000, 60, 100, 300, 500, 3600];
  return [...COMPONENT_KEYS.map((k, i) => components[k] / scales[i]!), ...valueFeatures(...args).slice(1)];
}

export function probabilities(score: number, draw: number) {
  const peak = Math.max(Math.abs(score), draw);
  const mass = [score, draw, -score].map(x => Math.exp(x - peak));
  const total = mass[0]! + mass[1]! + mass[2]!;
  return mass.map(x => x / total);
}

export function valueForward(weights: readonly number[], features: readonly number[]) {
  const hidden = [];
  let score = 0, draw = weights[VALUE_PARAMS - 1]!;
  for (let h = 0; h < UNITS; h++) {
    let sum = 0;
    for (let f = 0; f < CHANNELS; f++) sum += weights[f * UNITS + h]! * features[f]!;
    const y = Math.tanh(sum);
    hidden.push(y);
    score += y * weights[CHANNELS * UNITS + h]!;
    draw += y * y * weights[(CHANNELS + 1) * UNITS + h]!;
  }
  const p = probabilities(score, draw);
  if (!p.every(Number.isFinite)) throw new Error("Invalid value distribution");
  return { p, hidden };
}

export function calibratedValue(weights: readonly number[], base: SearchEvaluator): SearchEvaluator {
  if (weights.length !== VALUE_PARAMS || !weights.every(Number.isFinite)) throw new Error("Invalid value weights");
  return (snap, bank, side, heuristic) => {
    const { p } = valueForward(weights, channels(snap, bank, side));
    const estimate = 20 * (p[0]! - p[2]!);
    return Math.max(-99, Math.min(99, base(snap, bank, side, heuristic) + 0.35 * estimate));
  };
}
