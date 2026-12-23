// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml
import { MAX_GAME_TURNS } from "@chess-coach/starchess-core";

import type { OpponentPlanCounts } from "~/types/mlOpponent";

export function isOpponentPlanCounts(value: unknown): value is OpponentPlanCounts {
  if (!value || typeof value !== "object") return false;
  const { ml, strategic } = value as Partial<OpponentPlanCounts>;
  return typeof ml === "number" && Number.isInteger(ml) && ml >= 0
    && typeof strategic === "number" && Number.isInteger(strategic) && strategic >= 0
    && ml + strategic <= MAX_GAME_TURNS;
}
