// SPEC: _spec/ml-webgpu-policy.puml, _spec/ml-expanded-learning.puml
import { FEATURES, STATE_FEATURES } from "@chess-coach/policy";
import { scOutcome, type ScFenSnapshot } from "@chess-coach/starchess-core/engine";
import { observeMlParent, type MlPlanningContext } from "./context";
import artifact from "./frozen-model.json";
import { decodeFrozenWeights, FROZEN_MODEL_ID, type FrozenMlModel } from "./model";
import { preparePolicy } from "./policy";
import { rankerForward, type RankingInput } from "./ranker";
import { finishSearch, prepareSearch } from "./search";
import { TUTORIAL_PLANNING_PROFILE } from "./tactics";

export type WebPolicy = (batch: RankingInput) => Promise<number[]>;
type Engine = {
  embeddings: {
    create(request: { model: string; input: number[][] }): Promise<{
      model: string;
      data: { index: number; embedding: number[] }[];
    }>;
  };
};

export function encodeBatch({ state, actions }: RankingInput) {
  if (actions.length < 1 || actions.length > 256) throw new Error("Invalid policy batch");
  const bits = new Int32Array(1);
  const floating = new Float32Array(bits.buffer);
  function pairs(row: RankingInput["state"], offset: number, limit: number) {
    const data: number[] = [];
    if (row.values.length !== row.columns.length) throw new Error("Invalid policy input");
    let previous = -1;
    for (let i = 0; i < row.columns.length; ++i) {
      const column = row.columns[i]!;
      floating[0] = row.values[i]!;
      if (!Number.isFinite(floating[0]) || !Number.isInteger(column) || column <= previous || column >= limit)
        throw new Error("Invalid sparse feature");
      previous = column;
      data.push(offset + column, bits[0]!);
    }
    return data;
  }
  const context = pairs(state, 0, STATE_FEATURES);
  return actions.map(row => [state.columns.length, row.columns.length, ...context,
    ...pairs(row, STATE_FEATURES, FEATURES - STATE_FEATURES)]);
}

export function webPolicy(engine: Engine, modelId: string = FROZEN_MODEL_ID): WebPolicy {
  return async batch => {
    const response = await engine.embeddings.create({ model: modelId, input: encodeBatch(batch) });
    if (response.model !== modelId || response.data.length !== batch.actions.length)
      throw new Error("WebLLM policy response mismatch");
    return response.data.map(({ index, embedding }, i) => {
      if (index !== i || embedding.length !== 1 || !Number.isFinite(embedding[0]))
        throw new Error("Invalid WebLLM policy score");
      return embedding[0]!;
    });
  };
}

export function resilientWebPolicy(score: WebPolicy, onFailure: () => void, budgetMs: number): WebPolicy {
  if (!Number.isFinite(budgetMs) || budgetMs <= 0) throw new Error("Invalid WebLLM budget");
  let fallback: ReturnType<typeof decodeFrozenWeights> | undefined;
  return async batch => {
    if (!fallback) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("WebLLM deadline exceeded")), budgetMs);
        });
        const logits = await Promise.race([score(batch), timeout]);
        if (logits.length === batch.actions.length && Array.from(logits).every(Number.isFinite)) return logits;
      } catch {
        // Fall through to CPU scoring.
      } finally {
        clearTimeout(timer);
      }
      if (!fallback) {
        fallback = decodeFrozenWeights(artifact);
        onFailure();
      }
    }
    return rankerForward(fallback, batch).logits;
  };
}

export async function planWithWebPolicy(
  snapshot: ScFenSnapshot, ctx: MlPlanningContext, model: FrozenMlModel,
  score: WebPolicy, audit = false,
) {
  const profile = TUTORIAL_PLANNING_PROFILE;
  if (snapshot.phase !== "P" || scOutcome(snapshot)) return { actions: [], rows: 0 };
  if (snapshot.queue?.actions.length) throw new Error("ML planning requires an empty turn queue");
  const context = { ...ctx, observationJson: ctx.observationJson ?? observeMlParent(snapshot, ctx) };
  const prepared = prepareSearch(snapshot, context, profile);
  const { parent, incumbent, proposalPool } = prepared;
  const pool = preparePolicy([parent, context, incumbent, proposalPool], model);
  const logits = pool ? await score(pool.input) : [];
  const proposed = pool ? pool.choose(logits) : incumbent;
  const actions = finishSearch(prepared, context, model, proposed, profile).selected;
  if (!audit || !pool) return { actions, rows: logits.length };
  const cpu = rankerForward(model.policyWeights ?? decodeFrozenWeights(artifact), pool.input).logits;
  const maxError = Math.max(...cpu.map((value, i) => Math.abs(value - logits[i]!)));
  return { actions, rows: logits.length, maxError };
}
