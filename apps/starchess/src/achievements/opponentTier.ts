// SPEC: _spec/_plans/starchess-achievements.puml, _spec/apps/starchess/architecture/ml-adjutant.puml
import type { StarChessGameRecord } from "~/types/review";
import { isOpponentPlanCounts } from "~/utils/opponentPlanCounts";

export function achievementOpponent({ arenaPlayers, opponent, opponentPlanCounts }: Pick<
  StarChessGameRecord, "arenaPlayers" | "opponent" | "opponentPlanCounts"
>): StarChessGameRecord["opponent"] {
  if (arenaPlayers) return undefined;
  if (opponent !== "ml") return opponent;
  if (!isOpponentPlanCounts(opponentPlanCounts)) return undefined;
  if (opponentPlanCounts.strategic > 0) return "strategic";
  return opponentPlanCounts.ml > 0 ? "ml" : undefined;
}
