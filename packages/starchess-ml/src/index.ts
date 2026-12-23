// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml, _spec/ml-cc-tracking.puml
import { scOutcome, type ScActionInput, type ScFenSnapshot } from "@chess-coach/starchess-core/engine";
import { policyContext, type MlPlanningContext } from "./context";
import type { FrozenMlModel } from "./model";
import { select } from "./search";
import type { MlPlanningProfile } from "./tactics";

export { observeMlParent, type MlPlanningContext } from "./context";
export { FROZEN_MODEL_ID, loadFrozenModel, type FrozenMlModel } from "./model";
export { TUTORIAL_PLANNING_PROFILE, type MlPlanningProfile } from "./tactics";

export function planMl(
  snapshot: ScFenSnapshot,
  context: MlPlanningContext,
  model: FrozenMlModel,
  profile?: MlPlanningProfile,
): readonly ScActionInput[] {
  if (snapshot.phase !== "P" || scOutcome(snapshot)) return [];
  if (snapshot.queue?.actions.length) throw new Error("ML planning requires an empty turn queue");
  return select(snapshot, policyContext(snapshot, context), model, profile).selected;
}
