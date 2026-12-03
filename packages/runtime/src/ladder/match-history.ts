// SPEC: _spec/ladder-gate.puml
import { formatScFen, normalizeSnapGas, parseScFen } from "@chess-coach/starchess-core";
import type { ScActionInput, StarChessColor } from "@chess-coach/starchess-core/engine";
import { openGame, seedGame, settleGame } from "../../../contracts/src/game-session";
import type { GameSession } from "../../../contracts/src/game-session";
import { LadderPlanRejection, validatePlanAgainstParent } from "./drivers";
import { planKey } from "./plan-key";
import { enumerateCandidates } from "@chess-coach/policy";
import type { BcWindow } from "./bc-campaign";

/** Match-history winner windows live far above every self-play seed range. */
export const MATCH_HISTORY_SEED_BASE = 9000;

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
  /** Ply where the current engine diverged from the September recording; null = full replay. */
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
  perGame: readonly MatchHistoryGameRow[];
  windows: number;
  coveredWindows: number;
  notCoveredWindows: number;
};

const other = (side: "w" | "b"): "w" | "b" => (side === "w" ? "b" : "w");

/**
 * Winner-conditional reference labels from recorded human-vs-strategic games
 * (operator directive 2026-12-03, a post-reference corpus): whichever side
 * WON a game is that game's reference. Each game replays through the session
 * kernel from its recorded initial SCFEN with both sides' recorded plans; the
 * winner-side fogged observation (current v2 projection of the replayed
 * state) and the winner's committed plan form the label. The replay is
 * integrity-checked ply-by-ply against the recorded snapshots — at the first
 * divergence the game is TRUNCATED (pre-drift windows are exact replays of
 * real positions and stay; the drift ply is receipted). Draws have no winner
 * and are excluded. Callers processing multiple corpus files MUST pass
 * distinct seed bases (1000 slots apart) so game indexes never collide.
 */
export function harvestMatchHistoryWinners(games: readonly MatchHistoryGame[], seedBase = MATCH_HISTORY_SEED_BASE): {
  windows: BcWindow[];
  report: MatchHistoryWinnerReport;
} {
  if (!Array.isArray(games)) throw new Error("Match history: GAMES");
  const windows: BcWindow[] = [];
  const perGame: MatchHistoryGameRow[] = [];
  let winnerGames = 0;
  let drawGamesExcluded = 0;
  let truncatedGames = 0;
  let coveredWindows = 0;
  let notCoveredWindows = 0;

  for (const [gameIndex, game] of games.entries()) {
    if (game.result === "draw") {
      drawGamesExcluded += 1;
      continue;
    }
    if (game.result !== "win" && game.result !== "loss") throw new Error(`Match history: RESULT ${String(game.result)}`);
    const winner: StarChessColor = game.result === "win" ? game.playerColor : other(game.playerColor);
    if (game.scfens.length < 2 || game.resolves.length !== game.scfens.length - 1) {
      throw new Error(`Match history: SHAPE game ${gameIndex}`);
    }
    winnerGames += 1;

    const actionsOf = (queue: readonly Record<string, unknown>[], color: StarChessColor): readonly ScActionInput[] =>
      (queue ?? [])
        .filter((entry) => entry.color === color)
        .map(({ seq: _seq, ...action }) => action as unknown as ScActionInput);

    let session: GameSession;
    try {
      const snapshot = parseScFen(game.scfens[0]!);
      const bank = snapshot.stored ?? { w: 12, b: 12 };
      session = seedGame(snapshot, bank);
    } catch {
      perGame.push({ game: gameIndex, winner, windows: 0, covered: 0, truncatedAt: 0 });
      truncatedGames += 1;
      continue;
    }

    let gameWindows = 0;
    let gameCovered = 0;
    let truncatedAt: number | null = null;
    for (let ply = 0; ply < game.resolves.length; ply += 1) {
      const opened = openGame(session);
      session = opened.session;
      if (session.phase === "terminal") break;
      const plans = {
        w: actionsOf(game.resolves[ply]!.queue, "w"),
        b: actionsOf(game.resolves[ply]!.queue, "b"),
      } as { w: readonly ScActionInput[]; b: readonly ScActionInput[] };
      try {
        const committed = validatePlanAgainstParent(session.snapshot, winner, session.bank, plans[winner]).actions;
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
        session = settleGame(session, plans).session;
      } catch (error) {
        if (error instanceof LadderPlanRejection) {
          // The recorded plan failed admission against the replayed parent —
          // the engine has diverged from the recording; truncate here.
          truncatedAt = ply;
          break;
        }
        throw error;
      }
      const replayed = formatScFen(normalizeSnapGas(session.snapshot));
      if (ply + 1 < game.scfens.length && replayed !== game.scfens[ply + 1]) {
        truncatedAt = ply + 1;
        break;
      }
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
      perGame,
      windows: windows.length,
      coveredWindows,
      notCoveredWindows,
    },
  };
}
