// SPEC: _spec/ladder-gate.puml
export { actionKey, planKey, type PlanAction } from "@chess-coach/contracts/plan";
import type { PlanAction } from "@chess-coach/contracts/plan";

/** Coarse action-family signature used for family-level coverage/agreement. */
export const familyKey = (actions: readonly PlanAction[]): string => {
  if (actions.length === 0) return "pass";
  if (actions.length === 1) return actions[0]!.kind;
  return actions.map((action) => `${action.kind}:${action.timing}`).join("+");
};
