// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml, _spec/ml-blind-trial.puml
import { mulberry32 } from "@chess-coach/starchess-core";
import { FROZEN_MODEL_ID, loadFrozenModel, planMl, TUTORIAL_PLANNING_PROFILE } from "@chess-coach/starchess-ml";
import { createObservationHistory } from "@chess-coach/starchess-ml/observation-history";

import type { MlWorkerReply, MlWorkerRequest } from "~/types/mlOpponent";

const port = self as unknown as {
  onmessage: ((event: MessageEvent<MlWorkerRequest>) => void) | null;
  postMessage: (reply: MlWorkerReply) => void;
};

async function boot() {
  let model = loadFrozenModel();
  if (model.modelId !== FROZEN_MODEL_ID) throw new Error("Unexpected StarChess ML model");
  if (import.meta.env.DEV && import.meta.env.VITE_STARC_TRIAL_ID && self.name === import.meta.env.VITE_STARC_TRIAL_ID) {
    const { loadChallenger } = await import("@chess-coach/starchess-ml/challenger");
    const response = await fetch(new URL("/starchess/__trial/checkpoint.json", self.location.origin), { redirect: "error" });
    if (!response.ok) throw new Error("Trial checkpoint unavailable");
    model = await loadChallenger(await response.text(), self.name);
  }
  const history = createObservationHistory();
  port.onmessage = ({ data }) => {
    try {
      const { requestId, snapshot, context, seed } = data;
      const observed = history.observe(snapshot, context.side, context.bank, data.history);
      const actions = planMl(snapshot, { ...context, ...observed, rng: mulberry32(seed) },
        model, TUTORIAL_PLANNING_PROFILE);
      port.postMessage({ kind: "plan", requestId, actions, modelId: model.modelId });
    } catch {
      port.postMessage({ kind: "rejected", requestId: data.requestId });
    }
  };
  port.postMessage({ kind: "ready" });
}

void boot().catch(() => {
  port.postMessage({ kind: "unavailable" });
});
