// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml, _spec/ml-blind-trial.puml, _spec/ml-webgpu-policy.puml, _spec/ml-direct-policy.puml
import type { PackedResolves, ScAction, ScActionInput, ScFenSnapshot } from "@chess-coach/starchess-core";
import type { MlPlanningContext } from "@chess-coach/starchess-ml";

import type { MatchState } from "~/types/match";

export type OpponentPlanCounts = Readonly<{ ml: number; strategic: number }>;
export type SavedMlSessionHistory = { scfens: string[]; packed: PackedResolves };

export type StagedOpponentTurn = { state: MatchState; committed: () => void };

export type PlanningOpponent = {
  open: (state: MatchState) => void;
  stage: (state: MatchState) => StagedOpponentTurn | undefined;
  deferSubmit?: (state: MatchState, resume: () => void) => boolean;
  reset: () => void;
};

export type MlWorkerRequest = {
  audit?: boolean;
  requestId: number;
  snapshot: ScFenSnapshot;
  context: Omit<MlPlanningContext, "rng" | "observationJson">;
  seed: number;
  history: {
    opening: ScFenSnapshot;
    turns: readonly { actions: readonly ScAction[]; next: ScFenSnapshot }[];
  };
};

export type MlWorkerReply =
  | { kind: "ready" }
  | { kind: "unavailable" }
  | { kind: "rejected"; requestId: number }
  | { kind: "plan"; requestId: number; actions: readonly ScActionInput[]; modelId?: string;
      backend?: "webllm" | "cpu"; rows?: number; maxError?: number };
