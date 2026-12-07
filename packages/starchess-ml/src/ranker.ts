// SPEC: _spec/ml-architecture-pilot.puml, _spec/apps/starchess/architecture/ml-adjutant.puml
import { FEATURES, STATE_FEATURES, encodeFeatures } from "@chess-coach/policy";

export const HIDDEN = 32;
type Sparse = { columns: number[]; values: number[] };
export type RankingInput = {
  state: Sparse;
  actions: Sparse[];
};
export type RankerWeights = { stateWeights: Float64Array; actionWeights: Float64Array; output: Float64Array; bias: Float64Array };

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

function project(target: Float64Array, start: number, input: Sparse, matrix: Float64Array): void {
  for (let i = 0; i < input.columns.length; i++) {
    const offset = input.columns[i]! * HIDDEN;
    const value = input.values[i]!;
    for (let k = 0; k < HIDDEN; k++) target[start + k]! += value * matrix[offset + k]!;
  }
}

export type ModelKind = "legacy-mlp" | "split-encoders" | "action-only";

export function rankerForward(kind: ModelKind, weights: RankerWeights, window: RankingInput) {
  const legacy = kind === "legacy-mlp";
  const state = new Float64Array(HIDDEN);
  if (kind !== "action-only") project(state, 0, window.state, weights.stateWeights);
  if (!legacy) state.forEach((value, k) => { state[k] = Math.tanh(value); });
  const context = weights.output.map((value, k) => legacy ? value : value + state[k]!);
  const rows = new Float64Array(window.actions.length * HIDDEN);
  const logits = window.actions.map((action, row) => {
    const start = row * HIDDEN;
    rows.set(weights.bias, start);
    if (legacy) for (let k = 0; k < HIDDEN; k++) rows[start + k]! += state[k]!;
    project(rows, start, action, weights.actionWeights);
    let score = 0;
    for (let k = 0; k < HIDDEN; k++) {
      rows[start + k] = Math.max(0, rows[start + k]!);
      score += rows[start + k]! * context[k]!;
    }
    return score;
  });
  return { state, context, rows, logits };
}
