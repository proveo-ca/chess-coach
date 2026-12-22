// SPEC: _spec/packages/starchess-core/gas-phase-vacancy.puml, _spec/packages/starchess-core/scfen-queue.puml
import type { Square } from "../../model/square";
import type { ScActionInput } from "../../model/types";
import { marineSingleTarget } from "./stimStep";

export const gasDestination = (action: ScActionInput, at: Square): Square | undefined => {
  if (action.kind === "tacticalJump") return action.to;
  if (action.kind !== "stimStep") return undefined;
  return action.timing === "F" ? marineSingleTarget(at, action.color) ?? undefined : action.to;
};

export const conflictingGasLanding = (own: readonly ScActionInput[]): Square | undefined => {
  if (!own.some(a => a.kind === "tacticalJump")) return;
  const move = own.find(a => a.timing === "C");
  for (const step of own) {
    if (step.kind !== "stimStep") continue;
    const at = step.timing === "F" && move?.from === step.from ? move.to : step.from;
    const to = gasDestination(step, at);
    if (to && own.some(a => a.kind === "tacticalJump" && a.timing === step.timing && a.to === to)) return to;
  }
};
