// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml
import { planKey } from "@chess-coach/contracts/plan";
import { MAX_CANDIDATE_ACTIONS } from "@chess-coach/policy";
import { applyCandidate } from "@chess-coach/starchess-core";
import {
  attacksSquare,
  classicalActorAt,
  findCC,
  getSideVision,
  hostileMineOn,
  isTankSiegedAfterB,
  marineSingleTarget,
  MAX_MINES_PER_SIDE,
  pathContactSquares,
  placementToMap,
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
import type { Plan } from "./search";

export type MlPlanningProfile = Readonly<{
  visibleMines: true;
  marineCapture?: boolean;
  minePlacement?: boolean;
  promotionShield?: boolean;
  runnerMines?: boolean;
}>;

export const TUTORIAL_PLANNING_PROFILE: MlPlanningProfile = Object.freeze({
  visibleMines: true,
  marineCapture: true,
  minePlacement: true,
  promotionShield: true,
  runnerMines: true,
});

type Side = StarChessColor;
type Board = Map<Square, ScPiece>;
type Nominee = { actions: ScActionInput[]; score: number };

const LANE_DISCOUNT = 0.35;
const opposite = (side: Side): Side => side === "w" ? "b" : "w";

function boardVision(snapshot: ScFenSnapshot, board: Board, side: Side) {
  const sieged = new Set(snapshot.siegedTanks);
  return getSideVision(board, side, {
    mines: snapshot.mines,
    tankModeFor: (square) => sieged.has(square) ? "siege" : "tank",
  });
}

export function visibleMineParent(snapshot: ScFenSnapshot, side: Side): ScFenSnapshot {
  if (!snapshot.mines?.some((mine) => mine.color !== side)) return snapshot;
  const { litSquares } = boardVision(snapshot, placementToMap(snapshot.placement), side);
  const mines = snapshot.mines.filter((mine) => mine.color === side || litSquares.has(mine.at));
  return { ...snapshot, mines };
}

export function visibleBoard(snapshot: ScFenSnapshot, side: Side): Board {
  const board = placementToMap(snapshot.placement);
  const { litSquares, revealedPieces } = boardVision(snapshot, board, side);
  return new Map([...board].filter(([at, piece]) =>
    piece.color === side || litSquares.has(at) || revealedPieces.has(at)));
}

function classical(move: ScMove): ScActionInput {
  const { from, to, color, promotion } = move;
  return { timing: "C", kind: "classical", from, to, color, ...(promotion && { promotion }) };
}

function threatensCenter(board: Board, from: Square, center: Square, target: ScPiece, snapshot: ScFenSnapshot): boolean {
  if (attacksSquare(board, from, center)) return true;
  return scMovesFrom(board, from, target.color, snapshot).some((move) => {
    if (move.dropsAtResolve || move.firesInPlace) return false;
    const advanced = new Map(board);
    advanced.delete(from);
    advanced.set(move.to, { ...target, type: move.promotion ?? target.type });
    return attacksSquare(advanced, move.to, center);
  });
}

function marineCaptures(snapshot: ScFenSnapshot, board: Board, side: Side): Nominee[] {
  if (snapshot.gas[side] < specialGasCost("stimStep")) return [];
  const center = findCC(board, side);
  if (!center) return [];
  const nominees: Nominee[] = [];
  for (const [from, piece] of board) {
    if (piece.color !== side || piece.type !== "p") continue;
    const via = marineSingleTarget(from, side);
    if (!via || board.has(via) || hostileMineOn(snapshot.mines, side, via)) continue;
    if (!marineSingleTarget(via, side)) continue;

    const advanced = new Map(board);
    advanced.delete(from);
    advanced.set(via, piece);
    for (const move of scMovesFrom(advanced, via, side, snapshot)) {
      const target = move.capture;
      if (!target || move.dropsAtResolve) continue;
      const threatensCC = threatensCenter(board, move.to, center, target, snapshot);
      if (!threatensCC && target.type === "p" && !move.promotes) continue;
      const value = UNIT_COST[target.type] + (move.promotion ? UNIT_COST[move.promotion] : 0);
      const urgency = threatensCC ? (snapshot.ccLives[side] === 1 ? 12 : 5) : 0;
      nominees.push({
        actions: [{ timing: "B", kind: "stimStep", from, to: via, color: side }, classical(move)],
        score: urgency + value,
      });
    }
  }
  return nominees;
}

function mineClearances(snapshot: ScFenSnapshot, board: Board, side: Side): Nominee[] {
  if (!snapshot.mines?.some((mine) => mine.color !== side)) return [];
  const nominees: Nominee[] = [];
  for (const [from, piece] of board) {
    if (piece.color !== side || !["p", "r", "k"].includes(piece.type)) continue;
    for (const move of scMovesFrom(board, from, side, snapshot)) {
      if (!move.hostileMineOnTo || move.capture) continue;
      const diagonal = piece.type === "p" && from[0] !== move.to[0];
      if (!diagonal && !move.firesInPlace && piece.type !== "k") continue;
      nominees.push({ actions: [classical(move)], score: 2 });
    }
  }
  return nominees;
}

function mineCrossing(snapshot: ScFenSnapshot, board: Board, side: Side, plan: Plan): ScActionInput | undefined {
  return plan.find((action) => {
    if (action.kind === "stimStep" && action.to) return hostileMineOn(snapshot.mines, side, action.to);
    if (action.kind !== "classical") return false;
    const actor = classicalActorAt(board, plan, side, action.from);
    if (!actor || (actor.type === "r" && isTankSiegedAfterB(action.from, snapshot.siegedTanks ?? [], plan))) return false;
    const path = pathContactSquares(action.from, action.to, actor.type);
    if (actor.type === "p" && action.from[0] === action.to[0]) path.push(action.to);
    return path.some((square) => hostileMineOn(snapshot.mines, side, square));
  });
}

function mineAlternatives(snapshot: ScFenSnapshot, board: Board, side: Side, candidates: readonly Plan[]): Nominee[] {
  for (const plan of candidates) {
    const crossing = mineCrossing(snapshot, board, side, plan);
    if (!crossing) continue;
    const safeActions = plan.filter((action) => action !== crossing);
    const retained = safeActions.filter((action) => action.kind === "deploy" && action.timing === "B");
    if (mineCrossing(snapshot, board, side, safeActions)) return [{ actions: retained, score: 2 }];
    return [{ actions: safeActions, score: 2 }, { actions: retained, score: 2 }];
  }
  return [];
}

export function visibleMineFallback(snapshot: ScFenSnapshot, side: Side, baseline: Plan): Plan {
  if (!snapshot.mines?.some((mine) => mine.color !== side)) return baseline;
  const board = visibleBoard(snapshot, side);
  const alternatives = mineAlternatives(snapshot, board, side, [baseline]);
  return alternatives.find((candidate) => applyCandidate(snapshot, candidate, side))?.actions ?? baseline;
}

function distance(left: Square, right: Square): number {
  return Math.max(Math.abs(left.charCodeAt(0) - right.charCodeAt(0)), Math.abs(Number(left[1]) - Number(right[1])));
}

function laneValue(snapshot: ScFenSnapshot, board: Board, side: Side, at: Square): number {
  const center = findCC(board, side);
  if (!center) return 0;
  const occupant = board.get(at);
  if (occupant && (occupant.color !== side || occupant.type !== "n")) return 0;

  const open = new Map(board);
  open.delete(at);
  const enemy = opposite(side);
  const crosses = (from: Square, piece: ScPiece) =>
    scMovesFrom(open, from, enemy, snapshot).some((move) => {
      if (move.dropsAtResolve || move.firesInPlace || distance(move.to, center) >= distance(from, center)) return false;
      if (piece.type === "p" && from[0] === at[0] && move.to === at) return true;
      return pathContactSquares(from, move.to, piece.type).includes(at);
    });

  let value = 0;
  for (const [from, piece] of open) {
    if (piece.color !== enemy || piece.type === "n" || piece.type === "k") continue;
    if (UNIT_COST[piece.type] > value && crosses(from, piece)) value = UNIT_COST[piece.type];
  }
  const anchor = findCC(open, enemy);
  if (anchor && value < UNIT_COST.r) {
    for (const { to } of scMovesFrom(open, anchor, enemy, snapshot)) {
      if (to === at || open.has(to) || hostileMineOn(snapshot.mines, enemy, to)) continue;
      const tank = { type: "r", color: enemy } as const;
      open.set(to, tank);
      const crossesLane = crosses(to, tank);
      open.delete(to);
      if (crossesLane) return UNIT_COST.r * LANE_DISCOUNT;
    }
  }
  return value * LANE_DISCOUNT;
}

function minePlants(snapshot: ScFenSnapshot, board: Board, side: Side, candidates: readonly Plan[]): Nominee[] {
  if (snapshot.gas[side] < specialGasCost("spiderMine")) return [];
  if (snapshot.mines?.filter((mine) => mine.color === side).length === MAX_MINES_PER_SIDE) return [];
  const nominees: Nominee[] = [];
  for (const [from, piece] of board) {
    if (piece.color !== side || piece.type !== "n" || snapshot.mines?.some((mine) => mine.at === from)) continue;
    const score = laneValue(snapshot, board, side, from);
    if (score === 0) continue;
    const mine: ScActionInput = { timing: "B", kind: "spiderMine", from, color: side };
    for (const candidate of candidates) {
      if (candidate.length < MAX_CANDIDATE_ACTIONS) nominees.push({ actions: [mine, ...candidate], score });
    }
    nominees.push({ actions: [mine], score });
  }
  return nominees;
}

export function plantedMineValue(snapshot: ScFenSnapshot, side: Side, plan: Plan): number {
  const plant = plan.find((action) => action.kind === "spiderMine" && action.timing === "B");
  if (!plant || !snapshot.mines?.some((mine) => mine.color === side && mine.at === plant.from)) return 0;
  return laneValue(visibleMineParent(snapshot, side), visibleBoard(snapshot, side), side, plant.from);
}

export function tacticalNominee(
  snapshot: ScFenSnapshot,
  side: Side,
  candidates: readonly Plan[],
  profile: MlPlanningProfile,
): Plan | undefined {
  if (!profile.marineCapture && !profile.minePlacement &&
      !(profile.visibleMines && snapshot.mines?.some((mine) => mine.color !== side))) return undefined;
  const parent = visibleMineParent(snapshot, side);
  const board = visibleBoard(parent, side);
  const knownHostileMines = profile.visibleMines && parent.mines?.some((mine) => mine.color !== side);
  const nominees = [
    ...(profile.marineCapture ? marineCaptures(parent, board, side) : []),
    ...(knownHostileMines ? [
      ...mineClearances(parent, board, side),
      ...mineAlternatives(parent, board, side, candidates),
    ] : []),
    ...(profile.minePlacement ? minePlants(parent, board, side, candidates) : []),
  ];
  if (nominees.length === 0) return undefined;
  const existing = new Set(candidates.map(planKey));
  return nominees.sort((left, right) => right.score - left.score)
    .find((nominee) => !existing.has(planKey(nominee.actions)) && applyCandidate(parent, nominee, side))?.actions;
}
