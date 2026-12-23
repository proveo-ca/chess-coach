// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml, _spec/ml-blind-trial.puml, _spec/ml-webgpu-policy.puml, _spec/ml-direct-policy.puml
import { getSideVision, mulberry32 } from "@chess-coach/starchess-core";
import { FROZEN_MODEL_ID, loadFrozenModel, planMl, TUTORIAL_PLANNING_PROFILE } from "@chess-coach/starchess-ml";
import { createObservationHistory } from "@chess-coach/starchess-ml/observation-history";

import { schedule } from "~/adapters/timers";
import { policyBase, warmPolicy } from "~/ml/webPolicy";
import type { MlWorkerReply, MlWorkerRequest } from "~/types/mlOpponent";

const port = self as unknown as {
  onmessage: ((event: MessageEvent<MlWorkerRequest>) => void) | null;
  postMessage: (reply: MlWorkerReply) => void;
};

async function loadEngine(modelId: string, url: string) {
  const base = policyBase(url, self.location.origin);
  const entry = new URL("engine.js", base).href;
  const { CreateMLCEngine, ModelType } = await import(/* @vite-ignore */ entry);
  return CreateMLCEngine(modelId, { appConfig: { model_list: [{
    model_id: modelId, model_type: ModelType.embedding,
    model: new URL("resolve/main/", base).href, model_lib: new URL("resolve/main/policy.wasm", base).href,
    integrity: import.meta.env.VITE_STARC_POLICY_INTEGRITY,
  }] } });
}

async function startWebPolicy(modelId: string = FROZEN_MODEL_ID) {
  const url = import.meta.env.DEV && modelId !== FROZEN_MODEL_ID
    ? import.meta.env.VITE_STARC_CHALLENGER_URL : import.meta.env.VITE_STARC_POLICY_URL;
  const { webPolicy, resilientWebPolicy, planWithWebPolicy } = await import("@chess-coach/starchess-ml/webgpu");
  const engine = await loadEngine(modelId, url);
  return { score: webPolicy(engine, modelId), planWithWebPolicy, resilientWebPolicy, unload: () => engine.unload() };
}

async function directWeights(expected: string, size: number) {
  if (!/^[a-f0-9]{64}$/.test(expected) || import.meta.env.VITE_STARC_TRIAL_ID) throw new Error("Invalid direct configuration");
  const response = await fetch(new URL("/starchess/__direct/checkpoint.json", self.location.origin), { redirect: "error" });
  if (!response.ok) throw new Error("Direct checkpoint unavailable");
  const text = await response.text();
  if (text.length > 1024 * 1024) throw new Error("Direct checkpoint too large");
  const checkpoint = JSON.parse(text);
  const { version, source, params, id } = checkpoint;
  if (Object.keys(checkpoint).length !== 4 || version !== "starchess.direct-policy.v1" || id !== expected ||
      typeof source !== "string" || !/^[a-f0-9]{64}$/.test(source) ||
      !Array.isArray(params) || params.length !== size || !params.every(Number.isFinite))
    throw new Error("Invalid direct checkpoint");
  const bytes = new TextEncoder().encode(JSON.stringify({ version, source, params }));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
  if (digest !== expected) throw new Error("Direct checkpoint identity mismatch");
  return Float64Array.from(params);
}

async function deadline<T>(task: Promise<T>, ms: number) {
  let cancel = () => {};
  const timeout = new Promise<never>((_, reject) => {
    cancel = schedule(ms, () => reject(new Error("Direct WebLLM deadline exceeded")));
  });
  try { return await Promise.race([task, timeout]); }
  finally { cancel(); }
}

async function directGpu(modelId: string, weights: Float64Array) {
  const { directWebPolicy, planDirectWeb, verifyDirectWeb } = await import("@chess-coach/starchess-ml/direct-webgpu");
  const engine = await loadEngine(modelId, import.meta.env.VITE_STARC_POLICY_URL);
  const score = directWebPolicy(engine, modelId);
  try {
    await verifyDirectWeb(weights, score);
    return { score, planDirectWeb, unload: () => engine.unload() };
  } catch (error) {
    void engine.unload().catch(() => {});
    throw error;
  }
}

async function bootDirect() {
  const modelId = import.meta.env.VITE_STARC_DIRECT_ID;
  const { planDirect, PARAMS } = await import("@chess-coach/starchess-ml/direct-policy");
  const weights = await directWeights(modelId, PARAMS);
  const history = createObservationHistory();
  let gpu: Awaited<ReturnType<typeof directGpu>> | undefined;
  if (import.meta.env.VITE_STARC_WEBGPU === "1" && "gpu" in navigator) {
    const task = directGpu(modelId, weights);
    try { gpu = await deadline(task, 2500); }
    catch { void task.then(policy => policy.unload()).catch(() => {}); }
  }
  port.onmessage = async ({ data }) => {
    const { requestId, snapshot, context: { side, bank } } = data;
    try {
      const observation = history.observe(snapshot, side, bank, data.history)?.observationJson;
      if (!observation) throw new Error("Invalid direct observation history");
      const { litSquares } = getSideVision(snapshot.placement, side, {
        mines: snapshot.mines,
        tankModeFor: square => snapshot.siegedTanks?.includes(square) ? "siege" : "tank",
      });
      const mines = snapshot.mines?.filter(mine => mine.color !== side && litSquares.has(mine.at)).map(mine => mine.at) ?? [];
      const active = gpu;
      if (active) {
        try {
          const plan = await deadline(active.planDirectWeb(observation, weights, mines, active.score, data.audit), 300);
          port.postMessage({ kind: "plan", requestId, ...plan, modelId, backend: "webllm" });
          return;
        } catch {
          if (gpu === active) {
            gpu = undefined;
            void Promise.resolve().then(active.unload).catch(() => {});
          }
        }
      }
      const actions = planDirect(observation, weights, mines);
      port.postMessage({ kind: "plan", requestId, actions, modelId, backend: "cpu" });
    } catch {
      port.postMessage({ kind: "rejected", requestId });
    }
  };
  port.postMessage({ kind: "ready" });
}

async function boot() {
  if (import.meta.env.DEV && import.meta.env.MODE === "direct") return bootDirect();
  let model = loadFrozenModel();
  if (model.modelId !== FROZEN_MODEL_ID) throw new Error("Unexpected StarChess ML model");
  if (import.meta.env.DEV && import.meta.env.VITE_STARC_TRIAL_ID && self.name === import.meta.env.VITE_STARC_TRIAL_ID) {
    const { loadChallenger } = await import("@chess-coach/starchess-ml/challenger");
    const response = await fetch(new URL("/starchess/__trial/checkpoint.json", self.location.origin), { redirect: "error" });
    if (!response.ok) throw new Error("Trial checkpoint unavailable");
    model = await loadChallenger(await response.text(), self.name);
  }
  const strict = import.meta.env.DEV && import.meta.env.VITE_STARC_TRIAL_ID && import.meta.env.VITE_STARC_WEBGPU === "1"
    ? await startWebPolicy(model.modelId) : undefined;
  let warm: ReturnType<typeof warmPolicy> | undefined;
  const history = createObservationHistory();
  port.onmessage = async ({ data }) => {
    try {
      const { requestId, snapshot, context, seed } = data;
      const observed = history.observe(snapshot, context.side, context.bank, data.history);
      const ctx = { ...context, ...observed, rng: mulberry32(seed) };
      const gpu = strict ?? warm?.();
      const plan = gpu ? await gpu.planWithWebPolicy(snapshot, ctx, model, gpu.score, data.audit)
        : { actions: planMl(snapshot, ctx, model, TUTORIAL_PLANNING_PROFILE) };
      const backend = gpu && (strict || warm?.()) ? "webllm" : "cpu";
      port.postMessage({ kind: "plan", requestId, ...plan, modelId: model.modelId, backend });
      if (import.meta.env.VITE_STARC_WEBGPU === "1" && !strict && !warm && "gpu" in navigator)
        warm = warmPolicy(() => startWebPolicy());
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
