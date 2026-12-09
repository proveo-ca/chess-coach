// SPEC: _spec/ml-tutorial-curriculum.puml
import { applyCandidate } from "@chess-coach/starchess-core";
import {
  findCC,
  hostileMineOn,
  marineSingleTarget,
  rayBetween,
  scMovesFrom,
  specialGasCost,
  UNIT_COST,
  type ScActionInput,
  type ScFenSnapshot,
  type ScMove,
  type ScPiece,
  type Square,
  type StarChessColor,
} from "@chess-coach/starchess-core/engine";
import type { MlPlanningContext } from "./context";
import type { Plan } from "./search";
import { visibleBoard, type MlPlanningProfile } from "./tactics";

type Board = Map<Square, ScPiece>;
type Defense = { plan: Plan; mineAt?: Square };

export const MIN_RUNNER_CONFIDENCE = 0.5;

function runnerSquares(board: Board, context: MlPlanningContext): Square[] {
  const squares = new Set<Square>();
  for (const [at, piece] of board) {
    if (piece.color !== context.side && piece.type === "p") squares.add(at);
  }
  for (const ghost of context.runnerMemory?.ghosts ?? []) {
    if (ghost.confidence < MIN_RUNNER_CONFIDENCE) continue;
    for (const at of ghost.possible) {
      if (!board.has(at)) squares.add(at);
    }
  }
  return [...squares];
}

function shield(
  snapshot: ScFenSnapshot, board: Board, side: StarChessColor, enemy: StarChessColor,
  center: Square, runners: readonly Square[],
): Defense | undefined {
  for (const runner of runners) {
    const step = marineSingleTarget(runner, enemy);
    if (!step || board.has(step) || hostileMineOn(snapshot.mines, enemy, step)) continue;
    const next = marineSingleTarget(step, enemy);
    const promotion = next && snapshot.gasIncome[enemy] > 0 ? next : step;
    if (marineSingleTarget(promotion, enemy) || board.has(promotion) ||
        hostileMineOn(snapshot.mines, enemy, promotion)) continue;
    const ray = rayBetween(promotion, center);
    const at = ray.at(-1);
    if (!at || ray.some((square) => board.has(square) && square !== runner)) continue;
    const plan = [{ timing: "B", kind: "deploy", from: center, to: at, color: side, unit: "p" }] as const;
    if (applyCandidate(snapshot, { actions: [...plan], score: 0 }, side)) return { plan };
  }
}

function mineAndHop(
  snapshot: ScFenSnapshot, board: Board, side: StarChessColor, enemy: StarChessColor,
  runners: readonly Square[], incumbent: readonly Plan[],
): Defense | undefined {
  const farRank = enemy === "w" ? 8 : 1;
  for (const runner of runners) {
    if (Math.abs(farRank - Number(runner[1])) > 3) continue;
    const first = marineSingleTarget(runner, enemy);
    if (!first || hostileMineOn(snapshot.mines, enemy, first)) continue;
    const bike = board.get(first);
    if (bike && (bike.type !== "n" || bike.color !== side)) continue;
    const at = bike ? first : marineSingleTarget(first, enemy);
    if (!at || board.get(at)?.type !== "n" || board.get(at)?.color !== side) continue;
    if (snapshot.mines?.some((mine) => mine.at === at)) continue;

    const mine: ScActionInput = { timing: "B", kind: "spiderMine", from: at, color: side };
    const suggested = incumbent.flatMap((plan) => plan.filter((action) =>
      action.kind === "classical" && action.from === at && !hostileMineOn(snapshot.mines, side, action.to)));
    const hops = scMovesFrom(board, at, side, snapshot).filter((move) => !move.dropsAtResolve && !move.hostileMineOnTo);
    const capturedValue = (move: ScMove) => move.capture ? UNIT_COST[move.capture.type] : 0;
    const captures = hops.filter((move) => move.capture).sort((a, b) => capturedValue(b) - capturedValue(a));
    const asAction = ({ from, to }: ScMove): ScActionInput => ({ timing: "C", kind: "classical", from, to, color: side });
    for (const hop of [...captures.map(asAction), ...suggested, ...hops.map(asAction)]) {
      const plan = [mine, hop];
      if (applyCandidate(snapshot, { actions: plan, score: 0 }, side)) return { plan, mineAt: at };
    }
  }
}

export function nominatePromotionDefense(
  snapshot: ScFenSnapshot, context: MlPlanningContext, incumbent: readonly Plan[], profile?: MlPlanningProfile,
): Defense | undefined {
  const side = context.side;
  const canShield = profile?.promotionShield && context.bank[side] >= UNIT_COST.p &&
    snapshot.gas[side] >= specialGasCost("deploy");
  const canMine = profile?.runnerMines && snapshot.gas[side] >= specialGasCost("spiderMine");
  if (!canShield && !canMine) return undefined;
  const enemy = side === "w" ? "b" : "w";
  const board = visibleBoard(snapshot, side);
  const runners = runnerSquares(board, context);
  if (runners.length === 0) return undefined;
  const center = canShield && findCC(board, side);
  if (center) {
    const candidate = shield(snapshot, board, side, enemy, center, runners);
    if (candidate) return candidate;
  }
  return canMine ? mineAndHop(snapshot, board, side, enemy, runners, incumbent) : undefined;
}
