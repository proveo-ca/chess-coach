// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml
import { mulberry32 } from "@chess-coach/starchess-core";
import { FROZEN_MODEL_ID, loadFrozenModel, planMl, TUTORIAL_PLANNING_PROFILE } from "@chess-coach/starchess-ml";
import { createObservationHistory } from "@chess-coach/starchess-ml/observation-history";

import type { MlWorkerReply, MlWorkerRequest } from "~/types/mlOpponent";

const port = self as unknown as {
  onmessage: ((event: MessageEvent<MlWorkerRequest>) => void) | null;
  postMessage: (reply: MlWorkerReply) => void;
};

try {
  const model = loadFrozenModel();
  if (model.modelId !== FROZEN_MODEL_ID) throw new Error("Unexpected StarChess ML model");
  const history = createObservationHistory();
  port.onmessage = ({ data }) => {
    try {
      const { requestId, snapshot, context, seed } = data;
      const observed = history.observe(snapshot, context.side, context.bank, data.history);
      const actions = planMl(snapshot, { ...context, ...observed, rng: mulberry32(seed) },
        model, TUTORIAL_PLANNING_PROFILE);
      port.postMessage({ kind: "plan", requestId, actions });
    } catch {
      port.postMessage({ kind: "rejected", requestId: data.requestId });
    }
  };
  port.postMessage({ kind: "ready" });
} catch {
  port.postMessage({ kind: "unavailable" });
}
