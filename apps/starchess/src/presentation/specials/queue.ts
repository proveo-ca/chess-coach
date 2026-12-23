/**
 * Shared special queue helpers — timing + single-commit used by every arm.
 * (Split out of the original marine arm; its shim was deleted in plan phase 5.)
 * // SPEC: _spec/apps/starchess/core/board/planning-projection.puml
 */
import type { Square } from "chess.js";

import {
  marineSingleTarget,
  placementToMap,
  plannedMarineOrigin,
  type ScActionInput,
  type ScFenSnapshot,
  type SpawnPiece,
  type StarChessColor,
} from "@chess-coach/starchess-core";

import type { MatchStore } from "~/types/match";
import { isSquareVisibleToSide } from "~/presentation/board/fogVisibility";

export const queueActionPath = (
  action: ScActionInput,
  queue: readonly ScActionInput[],
  placement: string,
): { from: Square; to?: Square } => {
  if (action.timing !== "F" || action.kind !== "stimStep") return action;
  const from = plannedMarineOrigin(queue, action, at =>
    isSquareVisibleToSide(placement, action.color, at) && placementToMap(placement).get(at)?.type === "k");
  return { from, to: marineSingleTarget(from, action.color) ?? undefined };
};

export const queueActionPathLabel = (
  action: ScActionInput,
  queue: readonly ScActionInput[],
  placement: string,
): string => {
  const { from, to } = queueActionPath(action, queue, placement);
  return to ? `${from}→${to}` : from;
};

/** B if no classical yet this turn for the side; else F (stack order). */
export const specialTimingFor = (
  queue: ScFenSnapshot["queue"],
  color: StarChessColor,
): "B" | "F" => {
  const side = queue?.actions.filter((a) => a.color === color) ?? [];
  return side.some((a) => a.timing === "C") ? "F" : "B";
};

/** Queue one special; false when the queue rejected it (no mutation). */
export const tryQueue = (
  store: MatchStore,
  action: {
    timing: "B" | "F" | "C";
    kind: string;
    color: StarChessColor;
    from: Square;
    to?: Square;
    unit?: SpawnPiece;
  },
  okMsg: string,
): boolean => {
  const beforeSnap = store.state().liveSnapshot;
  store.dispatch({ type: "QUEUE_ACTION", action: action as never });
  const after = store.state();
  if (after.liveSnapshot === beforeSnap) return false;
  store.dispatch({ type: "QUEUE_REJECT", message: okMsg });
  return true;
};
