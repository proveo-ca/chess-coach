// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml, _spec/ml-blind-trial.puml, _spec/ml-webgpu-policy.puml
import { mulberry32 } from "@chess-coach/starchess-core";
import { FROZEN_MODEL_ID, loadFrozenModel, planMl, TUTORIAL_PLANNING_PROFILE } from "@chess-coach/starchess-ml";
import { createObservationHistory } from "@chess-coach/starchess-ml/observation-history";

import type { MlWorkerReply, MlWorkerRequest } from "~/types/mlOpponent";

const port = self as unknown as {
  onmessage: ((event: MessageEvent<MlWorkerRequest>) => void) | null;
  postMessage: (reply: MlWorkerReply) => void;
};

async function startWebPolicy() {
  const base = new URL(import.meta.env.VITE_STARC_POLICY_URL, self.location.origin);
  if (base.origin !== self.location.origin || !/^\/starchess\/__trial\/[a-f0-9]{64}\/$/.test(base.pathname))
    throw new Error("Invalid WebLLM trial URL");
  const entry = new URL("engine.js", base).href;
  const { CreateMLCEngine, ModelType } = await import(/* @vite-ignore */ entry);
  const { webPolicy, planWithWebPolicy } = await import("@chess-coach/starchess-ml/webgpu");
  const engine = await CreateMLCEngine(FROZEN_MODEL_ID, { appConfig: { model_list: [{
    model_id: FROZEN_MODEL_ID, model_type: ModelType.embedding,
    model: new URL("resolve/main/", base).href, model_lib: new URL("resolve/main/policy.wasm", base).href,
  }] } });
  return { score: webPolicy(engine), planWithWebPolicy };
}

async function boot() {
  let model = loadFrozenModel();
  if (model.modelId !== FROZEN_MODEL_ID) throw new Error("Unexpected StarChess ML model");
  if (import.meta.env.DEV && import.meta.env.VITE_STARC_TRIAL_ID && self.name === import.meta.env.VITE_STARC_TRIAL_ID) {
    const { loadChallenger } = await import("@chess-coach/starchess-ml/challenger");
    const response = await fetch(new URL("/starchess/__trial/checkpoint.json", self.location.origin), { redirect: "error" });
    if (!response.ok) throw new Error("Trial checkpoint unavailable");
    model = await loadChallenger(await response.text(), self.name);
  }
  const gpu = import.meta.env.DEV && import.meta.env.MODE === "trial-qa" && import.meta.env.VITE_STARC_WEBGPU === "1"
    ? await startWebPolicy() : undefined;
  const history = createObservationHistory();
  port.onmessage = async ({ data }) => {
    try {
      const { requestId, snapshot, context, seed } = data;
      const observed = history.observe(snapshot, context.side, context.bank, data.history);
      const ctx = { ...context, ...observed, rng: mulberry32(seed) };
      const plan = gpu ? await gpu.planWithWebPolicy(snapshot, ctx, model, gpu.score, data.audit)
        : { actions: planMl(snapshot, ctx, model, TUTORIAL_PLANNING_PROFILE) };
      port.postMessage({ kind: "plan", requestId, ...plan, modelId: model.modelId, backend: gpu ? "webllm" : "cpu" });
    } catch {
      port.postMessage({ kind: "rejected", requestId: data.requestId });
    }
  };
  port.postMessage({ kind: "ready" });
}

void boot().catch(error => {
  if (import.meta.env.DEV && import.meta.env.MODE === "trial-qa") console.error(error);
  port.postMessage({ kind: "unavailable" });
});
