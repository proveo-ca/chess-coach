// SPEC: _spec/ml-architecture-series.puml, _spec/ml-value-curve.puml, _spec/apps/starchess/architecture/ml-adjutant.puml
import {
  CC_MAX_LIVES,
  MAX_GAME_TURNS,
  MAX_STORED_MATERIAL,
  placementToMap,
  UNIT_COST,
  type ScFenSnapshot,
  type StarChessColor,
} from "@chess-coach/starchess-core/engine";
import type { SearchEvaluator } from "./search";

type Side = StarChessColor;
type Bank = Record<Side, number>;

export const VALUE_FEATURES = [
  "intercept", "cc-lives", "minerals", "gas", "materiel",
  "runner-count", "runner-progress", "knight-count", "rook-count", "queen-count",
  "cc-pressure", "endgame-cc-lives", "endgame-materiel",
] as const;
export const VALUE_LIMITS = { correctionWeight: 0.35, maxCorrection: 20, maxNonterminalValue: 99 } as const;

const opposite = (side: Side): Side => side === "w" ? "b" : "w";
const bounded = (value: number, maximum: number): number => Math.max(-maximum, Math.min(maximum, value));

function squareDistance(left: string, right: string): number {
  return Math.max(Math.abs(left.charCodeAt(0) - right.charCodeAt(0)), Math.abs(Number(left[1]) - Number(right[1])));
}

export function valueFeatures(snapshot: ScFenSnapshot, bank: Bank, side: Side): number[] {
  const opponent = opposite(side);
  const board = placementToMap(snapshot.placement);
  const centers: Partial<Record<Side, string>> = {};
  for (const [at, piece] of board) {
    if (piece.type === "k") centers[piece.color] = at;
  }
  let materiel = 0;
  let runners = 0;
  let runnerProgress = 0;
  let knights = 0;
  let rooks = 0;
  let queens = 0;
  let pressure = 0;
  for (const [at, piece] of board) {
    if (piece.type === "k") continue;
    const sign = piece.color === side ? 1 : -1;
    materiel += sign * UNIT_COST[piece.type];
    if (piece.type === "p") {
      runners += sign;
      runnerProgress += sign * (piece.color === "w" ? Number(at[1]) - 1 : 8 - Number(at[1]));
    }
    if (piece.type === "n") knights += sign;
    if (piece.type === "r") rooks += sign;
    if (piece.type === "q") queens += sign;
    const target = centers[opposite(piece.color)];
    if (target) pressure += sign * UNIT_COST[piece.type] * (1 - squareDistance(at, target) / 7);
  }
  const ccLives = (snapshot.ccLives[side] - snapshot.ccLives[opponent]) / CC_MAX_LIVES;
  const phase = snapshot.turn / MAX_GAME_TURNS;
  return [
    1, ccLives, (bank[side] - bank[opponent]) / MAX_STORED_MATERIAL, (snapshot.gas[side] - snapshot.gas[opponent]) / 3,
    materiel / 20, runners / 6, runnerProgress / 24, knights / 4, rooks / 4, queens / 3,
    pressure / 16, phase * ccLives, phase * materiel / 20,
  ];
}

export function dot(left: readonly number[], right: readonly number[]): number {
  return left.reduce((sum, value, index) => sum + value * right[index]!, 0);
}

export function createValueEvaluator(coefficients: readonly number[]): SearchEvaluator {
  return (snapshot, bank, side, heuristic) => {
    const delta = VALUE_LIMITS.correctionWeight * dot(coefficients, valueFeatures(snapshot, bank, side));
    return bounded(heuristic + bounded(delta, VALUE_LIMITS.maxCorrection), VALUE_LIMITS.maxNonterminalValue);
  };
}
