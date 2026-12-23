// SPEC: _spec/ml-direct-policy.puml, _spec/ml-webgpu-policy.puml
import { STATE_FEATURES } from "@chess-coach/policy";
import type { Square } from "@chess-coach/starchess-core/engine";
import { directSteps } from "./direct-policy";
import { sequenceForward, TOKENS, type Prefix, type SequenceRow } from "./sequence";
import type { webPolicy } from "./webgpu";

type Engine = Parameters<typeof webPolicy>[0];
export type DirectWebPolicy = (rows: SequenceRow[]) => Promise<number[]>;
const BATCH_SIZE = 256;
const FLOAT32_ONE = 0x3f800000;

function encodeRow({ features }: SequenceRow): number[] {
  if (!features.length || features.length > STATE_FEATURES) throw new RangeError("Invalid direct policy row");
  const encoded = [features.length, 0];
  for (const feature of features) {
    if (!Number.isInteger(feature) || feature < 0 || feature >= TOKENS)
      throw new RangeError("Invalid direct policy token");
    encoded.push(feature, FLOAT32_ONE);
  }
  return encoded;
}

export function directWebPolicy(engine: Engine, modelId: string): DirectWebPolicy {
  return async rows => {
    if (!rows.length) throw new RangeError("Empty direct policy batch");
    const scores: number[] = [];
    for (let start = 0; start < rows.length; start += BATCH_SIZE) {
      const input = rows.slice(start, start + BATCH_SIZE).map(encodeRow);
      const response = await engine.embeddings.create({ model: modelId, input });
      if (response.model !== modelId || response.data.length !== input.length)
        throw new Error("WebLLM direct policy response mismatch");
      for (let i = 0; i < response.data.length; i++) {
        const { index, embedding } = response.data[i]!;
        if (index !== i || embedding.length !== 1 || !Number.isFinite(embedding[0]))
          throw new Error("Invalid WebLLM direct policy score");
        scores.push(embedding[0]!);
      }
    }
    return scores;
  };
}

export async function verifyDirectWeb(weights: Float64Array, score: DirectWebPolicy) {
  const rows = Array.from({ length: TOKENS / 32 }, (_, i) => ({
    action: null, features: Array.from({ length: 32 }, (_, j) => 32 * i + j),
  }));
  const { logits } = sequenceForward(weights, rows);
  const actual = await score(rows);
  if (actual.length !== rows.length || !logits.every((x, i) => Math.abs(x - actual[i]!) < 1e-4))
    throw new Error("Direct WebLLM checkpoint mismatch");
}

export async function planDirectWeb(
  observation: string, weights: Float64Array, hostileMines: readonly Square[] | undefined,
  score: DirectWebPolicy, audit = false,
): Promise<{ actions: Prefix; rows: number; maxError?: number }> {
  const steps = directSteps(observation, weights, hostileMines);
  let step = steps.next();
  let rows = 0, maxError = 0;
  while (!step.done) {
    const batch = step.value;
    const scores = await score(batch);
    rows += batch.length;
    step = steps.next(scores);
    if (audit) {
      const { logits } = sequenceForward(weights, batch);
      for (let i = 0; i < batch.length; i++) maxError = Math.max(maxError, Math.abs(scores[i]! - logits[i]!));
    }
  }
  return { actions: step.value, rows, ...(audit && { maxError }) };
}
