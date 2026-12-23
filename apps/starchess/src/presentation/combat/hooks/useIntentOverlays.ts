// SPEC: _spec/apps/starchess/architecture/board-entities.puml
/**
 * Intent overlays from match store + review vision filter (app policy).
 * Presentation boards consume the result — they do not choose whose queue shows.
 */
import { createMemo } from "solid-js";

import {
  boardVisionFor,
  intentOverlayActions,
  intentOverlayViewer,
} from "~/presentation/combat/intentOverlayPolicy";
import { sameFlat, sameList } from "~/presentation/board/memoEquals";
import { intentOverlaysFromQueue } from "~/presentation/combat/intentOverlays";
import { reviewVisionFilter } from "~/store/reviewVisionStore";
import type { VisionMode } from "~/types/board";
import type { MatchStore, TimelineCue } from "~/types/match";

export const useIntentOverlays = (store: MatchStore) => {
  type Shot = Extract<TimelineCue, { kind: "attack" }>;
  const firedMisses = createMemo<Shot[]>((previous) => {
    const { active, cues, playingIds } = store.timeline();
    if (!active) return [];
    return cues.filter((c): c is Shot =>
      c.kind === "attack" && c.piece === "p" && !!c.fizzle &&
      (playingIds.includes(c.id) || previous.includes(c)));
  }, [], { equals: sameList });

  const overlays = createMemo(() => {
    const s = store.shell();
    const snap = store.view.displayedSnapshot();
    const filter = reviewVisionFilter();
    const actions = intentOverlayActions(
      s.phase,
      s.viewer,
      filter,
      snap.queue?.actions,
      store.reviewIntentActions(),
    );
    const viewer = intentOverlayViewer(s.phase, s.viewer, filter);
    const misses = firedMisses();
    const pending = misses.length ? actions?.filter(a =>
      a.timing !== "C" || !misses.some(c => c.color === a.color && c.from === a.from && c.to === a.to),
    ) : actions;
    return intentOverlaysFromQueue(pending, {
      placement: snap.placement,
      siegedTanks: snap.siegedTanks,
      mines: snap.mines,
      viewer,
    });
  });

  return overlays;
};

/** Fog / visionMode for LiveStarChessBoard from review filter + optional overrides. */
export const useBoardVision = (
  store: MatchStore,
  overrides?: () => { fog?: boolean; visionMode?: VisionMode },
) =>
  createMemo(() => {
    const o = overrides?.() ?? {};
    return boardVisionFor(store.shell().phase, reviewVisionFilter(), o);
  }, undefined, { equals: sameFlat });
