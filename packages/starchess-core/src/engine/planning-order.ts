// SPEC: _spec/turn-planning.puml, _spec/engine-consolidation.puml, _spec/packages/starchess-core/gas-phase-vacancy.puml
import { parseSquare, sq } from "./board";
import { canMarineDoubleStep } from "./moves";
import { gasDestination } from "../rules/specials/gasMovement";
import type { ScAction, ScActionInput, Square } from "./types";

export const orderGasPhase = (
  actions: readonly ScAction[],
  origin = (action: ScAction) => action.from,
): ScAction[] => {
  const ordered: ScAction[] = [];
  const pending: ScAction[] = [], effects: ScAction[] = [], deployments: ScAction[] = [];
  for (const action of actions) {
    if (action.kind === "stimStep" || action.kind === "tacticalJump") pending.push(action);
    else if (action.kind === "deploy") deployments.push(action);
    else effects.push(action);
  }
  while (pending.length) {
    const index = pending.findIndex(action => {
      const to = gasDestination(action, origin(action));
      return !pending.some(other => other !== action && origin(other) === to);
    });
    ordered.push(index >= 0 ? pending.splice(index, 1)[0]! : pending.shift()!);
  }
  return ordered.concat(effects, deployments);
};

export const orderBHeadsFirst = (actions: readonly ScAction[]): ScAction[] =>
  orderGasPhase([...actions].sort((a, b) => a.seq - b.seq));

export const classicalRewriteCoordinatesAfterB = (
  prefix: readonly ScActionInput[],
  classical: Extract<ScActionInput, { timing: "C" }>,
): { from: Square; to: Square } | null => {
  const before = prefix.find(action => action.timing === "B" && action.color === classical.color &&
    action.from === classical.from && action.to && (action.kind === "stimStep" || action.kind === "tacticalJump"));
  if (!before?.to) return null;
  const origin = parseSquare(before.from);
  const arrival = parseSquare(before.to);
  const target = parseSquare(classical.to);
  const to = sq(target.file + arrival.file - origin.file, target.rank + arrival.rank - origin.rank);
  if (!to) return null;
  if (before.kind === "stimStep") {
    const ranks = Math.abs(Number(classical.to[1]) - Number(classical.from[1]));
    const forward = (Number(classical.to[1]) - Number(classical.from[1])) * (before.color === "w" ? 1 : -1) > 0;
    if (classical.kind !== "classical" || classical.from[0] !== classical.to[0] || !forward ||
      (ranks !== 1 && (ranks !== 2 || !canMarineDoubleStep(classical.from, before.color)))) return null;
  } else if (before.to !== classical.to) return null;
  return { from: before.to, to };
};
