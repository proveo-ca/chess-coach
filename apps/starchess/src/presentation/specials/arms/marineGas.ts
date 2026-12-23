// SPEC: _spec/apps/starchess/core/board/planning-projection.puml
/**
 * Marine gas drop arm — the Marine `stimStep` handler.
 */
import type { PieceSymbol, Square } from "chess.js";

import {
  marineSingleTarget,
  type ScFenSnapshot,
} from "@chess-coach/starchess-core";

import type { MatchStore } from "~/types/match";
import { moveThenGasPromotes } from "~/presentation/board/hooks/useBoardInput";
import { queueActionPathLabel, specialTimingFor, tryQueue } from "~/presentation/specials/queue";
import type { ArmResult } from "~/presentation/specials/types";

/**
 * Marine gas drop: queue the Marine gas step (B, or F when a classical is already
 * queued). Last-rank intents open the PromotionModal (gas-only promote, or
 * move-then-gas conversion that peels C and queues B first).
 * Returns `"armed"` / `"pending"` / false.
 */
export const marineGasArm = (
  store: MatchStore,
  snap: ScFenSnapshot,
  ctx: { square: Square; piece: PieceSymbol },
): ArmResult | boolean => {
  if (ctx.piece !== "p") return false;
  const color = store.view.viewerColor();
  const timing = specialTimingFor(snap.queue, color);
  const to = marineSingleTarget(ctx.square, color);
  if (!to) {
    store.dispatch({
      type: "QUEUE_REJECT",
      message: "Marine cannot step forward off the board",
    });
    return false;
  }
  const lastRank = color === "w" ? "8" : "1";
  if (to[1] === lastRank) {
    // Gas-only promote from the approach rank — picker, then B + promotion.
    store.dispatch({
      type: "SET_PENDING_PROMOTION",
      pending: { color, from: ctx.square, to, via: "gas" },
    });
    store.dispatch({
      type: "QUEUE_REJECT",
      message: `Promote ${ctx.square}→${to} — pick a unit`,
    });
    return "pending";
  }
  // Move-then-gas onto last rank: F would park a marine on 8/1 with no
  // picker. Peel the mid-step C, queue B, open PromotionModal (same as
  // gas-then-move via gasStackPromotes).
  const convert = moveThenGasPromotes(snap, color, ctx.square, to);
  if (convert) {
    store.dispatch({ type: "REMOVE_ACTION", seq: convert.seq });
    if (
      !tryQueue(
        store,
        { timing: "B", kind: "stimStep", color, from: ctx.square, to },
        `Gas step ${ctx.square}→${to} queued · pick promotion`,
      )
    ) {
      return false;
    }
    store.dispatch({
      type: "SET_PENDING_PROMOTION",
      pending: { color, from: ctx.square, to },
    });
    return "armed";
  }
  const step = { timing, kind: "stimStep", color, from: ctx.square, to } as const;
  return tryQueue(
    store,
    step,
    `Gas step ${queueActionPathLabel(step, snap.queue?.actions ?? [], snap.placement)} queued · End to resolve`,
  )
    ? "armed"
    : false;
};
