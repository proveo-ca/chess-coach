// SPEC: _spec/_plans/forfeit-as-loss.puml, _spec/apps/starchess/architecture/ml-adjutant.puml
/**
 * Persist live StarChess match for refresh resume — SCFEN + map + human team +
 * opponent script.
 */
import { MAX_GAME_TURNS, MAX_STORED_MATERIAL, formatScFen, type StarChessColor } from "@chess-coach/starchess-core";

import { captureMlSessionHistory } from "~/ml/sessionHistory";
import type { BoardVariant } from "~/types/board";
import { isAdjutantKind, type AdjutantKind } from "~/types/newGame";
import type { MatchPlanningWindow, MatchState } from "~/types/match";
import type { OpponentPlanCounts, SavedMlSessionHistory } from "~/types/mlOpponent";
import { isOpponentPlanCounts } from "~/utils/opponentPlanCounts";

export const MATCH_SESSION_KEY = "starchess_match_session";

export type MatchSessionBlob = {
  v: 1;
  id: string;
  startedAt: string;
  scfen: string;
  map: BoardVariant;
  playerColor: StarChessColor;
  /**
   * Adjutant script playing the opponent. Absent on blobs written before the
   * opponent was selectable — those resume on the naive script, as they did.
   */
  opponent?: AdjutantKind;
  planningWindow?: MatchPlanningWindow;
  opponentPlanCounts?: OpponentPlanCounts;
  opponentPlanTurn?: number;
  mlHistory?: SavedMlSessionHistory;
  economies: {
    w: { stored: number; deployed: number };
    b: { stored: number; deployed: number };
  };
};

export const matchSessionFromState = (
  state: MatchState,
  map: BoardVariant,
  meta: { id: string; startedAt: string; opponent?: AdjutantKind },
): MatchSessionBlob => ({
  v: 1,
  id: meta.id,
  startedAt: meta.startedAt,
  scfen: formatScFen(state.liveSnapshot),
  map,
  playerColor: state.playerColor,
  opponent: meta.opponent,
  ...(meta.opponent === "ml" ? {
    planningWindow: {
      turnStartChecksApplied: state.turnStartChecksApplied,
      planningMineralSpend: { ...state.planningMineralSpend },
    },
    opponentPlanCounts: state.opponentPlanCounts && { ...state.opponentPlanCounts },
    opponentPlanTurn: state.opponentPlanTurn,
    mlHistory: captureMlSessionHistory(state),
  } : {}),
  economies: {
    w: { ...state.economies.w },
    b: { ...state.economies.b },
  },
});

export const saveMatchSession = (blob: MatchSessionBlob): void => {
  try {
    localStorage.setItem(MATCH_SESSION_KEY, JSON.stringify(blob));
  } catch (e) {
    console.error("Failed to save StarChess match session", e);
  }
};

export const loadMatchSession = (): MatchSessionBlob | null => {
  try {
    const raw = localStorage.getItem(MATCH_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as MatchSessionBlob;
    if (parsed?.v !== 1 || typeof parsed.scfen !== "string") return null;
    if (parsed.playerColor !== "w" && parsed.playerColor !== "b") return null;
    if (typeof parsed.id !== "string" || typeof parsed.startedAt !== "string") {
      return null;
    }
    const opponent = isAdjutantKind(parsed.opponent) ? parsed.opponent : undefined;
    const window = parsed.planningWindow;
    const planningWindow = opponent === "ml" && window
      && typeof window.turnStartChecksApplied === "boolean"
      && (["w", "b"] as const).every((side) => {
        const value = window.planningMineralSpend?.[side];
        return Number.isInteger(value) && value >= 0 && value <= MAX_STORED_MATERIAL;
      }) ? window : undefined;
    const counts = parsed.opponentPlanCounts;
    const turn = parsed.opponentPlanTurn;
    const opponentPlanCounts = opponent === "ml" && isOpponentPlanCounts(counts)
      ? { ml: counts.ml, strategic: counts.strategic }
      : undefined;
    const opponentPlanTurn = opponent === "ml" && typeof turn === "number" && Number.isInteger(turn)
      && turn >= 0 && turn < MAX_GAME_TURNS ? turn : undefined;
    const mlHistory = opponent === "ml" ? parsed.mlHistory : undefined;
    return { ...parsed, opponent, planningWindow, opponentPlanCounts, opponentPlanTurn, mlHistory };
  } catch (e) {
    console.error("Failed to load StarChess match session", e);
    return null;
  }
};

export const clearMatchSession = (): void => {
  try {
    localStorage.removeItem(MATCH_SESSION_KEY);
  } catch (e) {
    console.error("Failed to clear StarChess match session", e);
  }
};
