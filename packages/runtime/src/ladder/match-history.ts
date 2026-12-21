// SPEC: _spec/ladder-gate.puml, _spec/ml-architecture-series.puml, _spec/ml-human-proxy.puml
import { formatScFen, normalizeSnapGas, parseScFen } from "@chess-coach/starchess-core";
import { AddScActionError, type StarChessColor } from "@chess-coach/starchess-core/engine";
import { GameAdmissionError, openGame, seedGame, settleGame, type GamePlans, type GameSession } from "../../../contracts/src/game-session";
import { nativeIntentsShape } from "../../../contracts/src/native-intents";
import { planKey } from "./plan-key";
import { enumerateCandidates } from "@chess-coach/policy";
import type { BcWindow } from "./bc-campaign";

/** Match-history winner windows live far above every self-play seed range. */
export const MATCH_HISTORY_SEED_BASE = 9000;
/** Bounded operator-supplied corpus input. */
export const MAX_CORPUS_FILE_BYTES = 128 * 1024 * 1024;
export const MAX_CORPUS_GAMES = 1000;
export const MAX_CORPUS_PLIES = 256;

/** The exported match-history JSON (apps/starchess/src/app/historyExport.ts). */
export type MatchHistoryGame = {
  playerColor: "w" | "b";
  /** Player-perspective outcome — the winner is the reference side. */
  result: "win" | "loss" | "draw";
  scfens: readonly string[];
  resolves: readonly { queue: readonly Record<string, unknown>[] }[];
};

export type MatchHistoryGameRow = {
  game: number;
  /** Reference (winner) side. */
  winner: "w" | "b";
  windows: number;
  covered: number;
  /** Ply where the current engine diverged from the historical recording; null = full replay. */
  truncatedAt: number | null;
};

export type MatchHistoryWinnerReport = {
  version: "chess-coach.match-history.v1";
  games: number;
  /** Games whose winner provides reference labels. */
  winnerGames: number;
  /** Draws carry no winner — excluded by the operator directive. */
  drawGamesExcluded: number;
  /** Games whose replay drifted mid-game — pre-drift windows are kept, receipted here. */
  truncatedGames: number;
  /** Malformed games skipped without aborting the campaign. */
  malformedGamesSkipped: number;
  perGame: readonly MatchHistoryGameRow[];
  windows: number;
  coveredWindows: number;
  notCoveredWindows: number;
};

const other = (side: "w" | "b"): "w" | "b" => (side === "w" ? "b" : "w");

export function isMatchHistoryGame(value: unknown): value is MatchHistoryGame {
  if (!value || typeof value !== "object") return false;
  const { playerColor, result, scfens, resolves } = value as Partial<MatchHistoryGame>;
  return (playerColor === "w" || playerColor === "b") &&
    (result === "win" || result === "loss" || result === "draw") &&
    Array.isArray(scfens) && Array.isArray(resolves) &&
    scfens.length >= 2 && resolves.length === scfens.length - 1 && resolves.length <= MAX_CORPUS_PLIES &&
    scfens.every(snapshot => typeof snapshot === "string") &&
    resolves.every(entry => entry && Array.isArray(entry.queue) &&
      entry.queue.every((action: unknown) => action && typeof action === "object" && !Array.isArray(action)));
}

class InvalidHistoryOpening extends Error {}

export function replayMatchHistoryGame(
  game: MatchHistoryGame,
  onDecision: (session: GameSession, plans: GamePlans, ply: number) => void,
  legacy?: { onSpecialsUsedDifference: () => void },
): { truncatedAt: number | null; automatic: number; session: GameSession } {
  if (!isMatchHistoryGame(game)) throw new Error("Match history: GAME");
  let session: GameSession;
  try {
    const snapshot = parseScFen(game.scfens[0]!);
    session = seedGame(snapshot, snapshot.stored ?? { w: 12, b: 12 });
  } catch (cause) {
    throw new InvalidHistoryOpening("Match history: OPENING", { cause });
  }

  let automatic = 0;
  let ply = 0;
  const divergence = () => ({ truncatedAt: ply, automatic, session });
  const matches = (settled = false) => {
    const actual = formatScFen(normalizeSnapGas(session.snapshot));
    const recorded = game.scfens[ply]!;
    if (actual === recorded) return true;
    if (!settled || !legacy) return false;
    const expected = parseScFen(recorded);
    if (formatScFen(expected) !== recorded ||
        formatScFen({ ...expected, specialsUsed: session.snapshot.specialsUsed }) !== actual) return false;
    legacy.onSpecialsUsedDifference();
    return true;
  };
  while (ply < game.resolves.length) {
    if (session.phase === "terminal") return divergence();
    const opened = openGame(session);
    session = opened.session;
    if (opened.native.kind === "opened" && opened.native.value.result.asResolve) {
      if (game.resolves[ply]!.queue.length !== 0) return divergence();
      ply++;
      if (!matches()) return divergence();
      automatic++;
      if (session.phase === "terminal" || ply === game.resolves.length) continue;
    }

    const queue = game.resolves[ply]!.queue;
    const actions = (side: StarChessColor) => nativeIntentsShape.safeParse(
      queue.filter(action => action.color === side).map(({ seq: _seq, ...action }) => action),
    );
    const white = actions("w");
    const black = actions("b");
    if (!white.success || !black.success || white.data.length + black.data.length !== queue.length) return divergence();
    const plans = { w: white.data, b: black.data };
    const parent = session;
    try {
      session = settleGame(parent, plans).session;
    } catch (error) {
      if (error instanceof GameAdmissionError || error instanceof AddScActionError) return divergence();
      throw error;
    }
    if (!legacy) onDecision(parent, plans, ply);
    ply++;
    if (!matches(true)) return divergence();
    if (legacy) onDecision(parent, plans, ply - 1);
  }
  return { truncatedAt: null, automatic, session };
}

export function harvestMatchHistoryWinners(games: readonly MatchHistoryGame[], seedBase = MATCH_HISTORY_SEED_BASE): {
  windows: BcWindow[];
  report: MatchHistoryWinnerReport;
} {
  if (!Array.isArray(games)) throw new Error("Match history: GAMES");
  if (games.length > MAX_CORPUS_GAMES) throw new Error(`Match history: GAMES_CAP ${games.length} > ${MAX_CORPUS_GAMES}`);
  const windows: BcWindow[] = [];
  const perGame: MatchHistoryGameRow[] = [];
  let winnerGames = 0;
  let drawGamesExcluded = 0;
  let truncatedGames = 0;
  let malformedGamesSkipped = 0;
  let coveredWindows = 0;
  let notCoveredWindows = 0;

  for (const [gameIndex, game] of games.entries()) {
    if (!isMatchHistoryGame(game)) {
      malformedGamesSkipped += 1;
      continue;
    }
    if (game.result === "draw") {
      drawGamesExcluded += 1;
      continue;
    }
    const winner: StarChessColor = game.result === "win" ? game.playerColor : other(game.playerColor);
    winnerGames += 1;

    let gameWindows = 0;
    let gameCovered = 0;
    let truncatedAt: number | null;
    try {
      truncatedAt = replayMatchHistoryGame(game, (session, plans, ply) => {
        const committed = plans[winner];
        const observationJson = JSON.stringify(session.recipients[winner].observation);
        const keys = enumerateCandidates(observationJson).candidates.map((candidate) => planKey(candidate.actions));
        const teacherKey = planKey(committed);
        const rank = keys.indexOf(teacherKey);
        if (rank === -1) {
          notCoveredWindows += 1;
        } else {
          coveredWindows += 1;
          gameCovered += 1;
        }
        windows.push({
          seedIndex: seedBase + gameIndex,
          unit: 0,
          window: ply,
          side: winner,
          observationJson,
          teacherActions: committed,
          teacherKey,
          teacherRank: rank === -1 ? null : rank,
        });
        gameWindows += 1;
      }).truncatedAt;
    } catch (error) {
      if (!(error instanceof InvalidHistoryOpening)) throw error;
      truncatedAt = 0;
    }
    if (truncatedAt !== null) truncatedGames += 1;
    perGame.push({ game: gameIndex, winner, windows: gameWindows, covered: gameCovered, truncatedAt });
  }

  return {
    windows,
    report: {
      version: "chess-coach.match-history.v1",
      games: games.length,
      winnerGames,
      drawGamesExcluded,
      truncatedGames,
      malformedGamesSkipped,
      perGame,
      windows: windows.length,
      coveredWindows,
      notCoveredWindows,
    },
  };
}
