// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml
import { scOutcome, type ScActionInput, type ScFenSnapshot } from "@chess-coach/starchess-core/engine";
import { observeMlParent, type MlPlanningContext } from "./context";
import type { FrozenMlModel } from "./model";
import { select } from "./search";

export { observeMlParent, type MlPlanningContext } from "./context";
export { FROZEN_MODEL_ID, loadFrozenModel, type FrozenMlModel } from "./model";

export function planMl(
  snapshot: ScFenSnapshot,
  context: MlPlanningContext,
  model: FrozenMlModel,
): readonly ScActionInput[] {
  if (snapshot.phase !== "P" || scOutcome(snapshot)) return [];
  if (snapshot.queue?.actions.length) throw new Error("ML planning requires an empty turn queue");
  const observationJson = context.observationJson ?? observeMlParent(snapshot, context);
  return select(snapshot, { ...context, observationJson }, model).selected;
}
