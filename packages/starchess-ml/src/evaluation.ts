// SPEC: _spec/ml-live-evaluation.puml
import type { Observation } from "@chess-coach/contracts";
import {
  attacksSquare, CANONICAL_OPENING_PLACEMENT, CC_MAX_LIVES, energyForTurn, estimateStoredFromSnap,
  findCC, getSideVision, marineSingleTarget, OPENING_STORED_MATERIAL, placementToMap,
  scMovesFor, scOutcome, UNIT_COST,
  type ScFenSnapshot, type ScMine, type ScPiece, type Square, type StarChessColor,
} from "@chess-coach/starchess-core/engine";

export const EVALUATION_VERSION = "starchess.position.v1";
export const COMPONENT_KEYS = ["bank", "supply", "gas", "vision", "positioning", "defense", "cc"] as const;
export const MINERAL_POINTS = 100;
export const TERMINAL_POINTS = 100_000;

type Side = StarChessColor;
type Board = Map<Square, ScPiece>;
type Bank = Readonly<Record<Side, number>>;
type Field = { board: Board; mines: readonly ScMine[]; siege: ReadonlySet<Square> };
export type EvaluationComponents = Record<typeof COMPONENT_KEYS[number], number>;
export type Evaluation = {
  version: typeof EVALUATION_VERSION;
  side: Side;
  scope: "recipient" | "full";
  turn: number;
  components: EvaluationComponents;
  total: number;
  outcome: "win" | "draw" | "loss" | null;
};

const enemyOf = (side: Side): Side => side === "w" ? "b" : "w";
const distance = (a: Square, b: Square) =>
  Math.max(Math.abs(a.charCodeAt(0) - b.charCodeAt(0)), Math.abs(Number(a[1]) - Number(b[1])));

function vision({ board, mines, siege }: Field, side: Side) {
  return getSideVision(board, side, { mines, tankModeFor: at => siege.has(at) ? "siege" : "tank" });
}

function strength(field: Field, side: Side, minerals: number, gas: number, lives: number): EvaluationComponents {
  const { board, mines, siege } = field;
  const own = findCC(board, side);
  const target = findCC(board, enemyOf(side));
  const { litSquares, revealedPieces } = vision(field, side);
  const score = {
    bank: minerals * MINERAL_POINTS,
    supply: 0,
    gas: gas * 20,
    vision: 2 * litSquares.size + 8 * revealedPieces.size,
    positioning: 0,
    defense: 0,
    cc: 1200 * lives - (lives === 1 ? 600 : 0),
  };
  for (const square of litSquares) {
    if (target && distance(square, target) <= 1) score.vision += 6;
    if (Number(square[1]) === (side === "w" ? 8 : 1)) score.vision += 2;
  }
  for (const [square, piece] of board) {
    if (piece.color !== side) continue;
    if (target && attacksSquare(board, square, target)) {
      score.positioning += 60;
      if (litSquares.has(target)) score.defense += 500;
    }
    if (piece.type === "k") continue;
    score.supply += UNIT_COST[piece.type] * MINERAL_POINTS;
    if (own && distance(square, own) === 1) score.defense += 12;
    if (piece.type === "p") {
      const remaining = side === "w" ? 8 - Number(square[1]) : Number(square[1]) - 1;
      const next = marineSingleTarget(square, side);
      score.positioning += 10 * Math.max(0, 6 - remaining);
      if (!next || board.has(next) || mines.some(m => m.at === next && m.color !== side)) continue;
      if (remaining === 1) score.positioning += 280;
      if (remaining === 2 && gas > 0) {
        const last = marineSingleTarget(next, side)!;
        if (!board.has(last) && !mines.some(m => m.at === last && m.color !== side)) score.positioning += 160;
      }
    }
  }
  for (const mine of mines) {
    if (mine.color !== side) continue;
    score.defense += own && distance(mine.at, own) <= 2 ? 30 : 15;
    const approach = marineSingleTarget(mine.at, side);
    const runner = approach && board.get(approach);
    if (runner && runner.type === "p" && runner.color !== side) score.defense += 90;
  }
  const moves = scMovesFor(board, side, { mines, siegedTanks: siege });
  score.positioning += moves.filter(m => !m.dropsAtResolve && !m.hostileMineOnTo).length;
  return score;
}

function difference(
  side: Side, turn: number, scope: Evaluation["scope"], ours: EvaluationComponents,
  theirs: EvaluationComponents, outcome: Evaluation["outcome"],
): Evaluation {
  const components = { ...ours };
  let total = 0;
  for (const key of COMPONENT_KEYS) {
    components[key] -= theirs[key];
    total += components[key];
  }
  if (outcome) {
    const terminal = outcome === "draw" ? 0 : outcome === "win" ? TERMINAL_POINTS : -TERMINAL_POINTS;
    components.cc += terminal - total;
    total = terminal;
  }
  return { version: EVALUATION_VERSION, side, turn, scope, components, total, outcome };
}

export function evaluatePosition(snapshot: ScFenSnapshot, bank: Bank, side: Side): Evaluation {
  const field = {
    board: placementToMap(snapshot.placement), mines: snapshot.mines ?? [], siege: new Set(snapshot.siegedTanks),
  };
  const points = (color: Side) => strength(field, color, bank[color], snapshot.gas[color], snapshot.ccLives[color]);
  const end = scOutcome(snapshot);
  return difference(side, snapshot.turn, "full", points(side), points(enemyOf(side)),
    !end ? null : end.draw ? "draw" : end.winner === side ? "win" : "loss");
}

const opening = strength({
  board: placementToMap(CANONICAL_OPENING_PLACEMENT), mines: [], siege: new Set(),
}, "w", OPENING_STORED_MATERIAL, energyForTurn(0), CC_MAX_LIVES);

function recipient(field: Field, side: Side, turn: number, minerals: number, gas: number, lives: number): Evaluation {
  const ours = strength(field, side, minerals, gas, lives);
  const theirs = strength(field, enemyOf(side), OPENING_STORED_MATERIAL, energyForTurn(turn), CC_MAX_LIVES);
  const budget = opening.supply + estimateStoredFromSnap({ turn }) * MINERAL_POINTS;
  theirs.supply = Math.max(theirs.supply, budget - theirs.bank);
  theirs.bank = Math.max(0, budget - theirs.supply);
  for (const key of ["positioning", "vision", "defense"] as const) {
    theirs[key] = Math.max(theirs[key], opening[key]);
  }
  return difference(side, turn, "recipient", ours, theirs, null);
}

export function evaluateObservation(observation: Observation): Evaluation {
  const { own, cells, side, turn } = observation;
  const board: Board = new Map();
  for (const cell of cells) {
    if (cell.visibility !== "unknown" && cell.piece) board.set(cell.square, cell.piece);
  }
  const mines = own.mines.map(at => ({ color: side, at }));
  return recipient({ board, mines, siege: new Set(own.siegedTanks) }, side, turn, own.minerals, own.gas, own.ccLives);
}

export function evaluateLive(snapshot: ScFenSnapshot, side: Side, minerals: number): Evaluation {
  const board = placementToMap(snapshot.placement);
  const siege = new Set(snapshot.siegedTanks?.filter(at => board.get(at)?.color === side));
  const mines = snapshot.mines?.filter(m => m.color === side) ?? [];
  const field = { board, mines, siege };
  const { litSquares, revealedPieces } = vision(field, side);
  for (const [at, piece] of board) {
    if (piece.color !== side && !litSquares.has(at) && !revealedPieces.has(at)) board.delete(at);
  }
  return recipient(field, side, snapshot.turn, minerals, snapshot.gas[side], snapshot.ccLives[side]);
}
