// SPEC: _spec/ml-cc-tracking.puml
import { emptyCCIntel, type CCIntel } from "@chess-coach/starchess-core";
import {
  CC_MAX_LIVES, getSideVision, isScMoveShape, parseSquare, placementToMap, sq,
  type EndScTurnResult, type ScFenSnapshot, type Square, type StarChessColor,
} from "@chess-coach/starchess-core/engine";

type View = Pick<ScFenSnapshot, "placement" | "mines" | "siegedTanks">;
export type MlCcState = { ccIntel: CCIntel; enemyCcLives: number };

const SQUARES = Array.from({ length: 64 }, (_, index) => sq(Math.floor(index / 8), index % 8 + 1)!);
const NEIGHBORS = new Map(SQUARES.map(from => [from, SQUARES.filter(to => isScMoveShape("k", from, to))]));
const STAY_PROBABILITY = 0.75;

function vision(view: View, side: StarChessColor) {
  const board = placementToMap(view.placement);
  const { litSquares, revealedPieces } = getSideVision(board, side, {
    mines: view.mines,
    tankModeFor: at => view.siegedTanks?.includes(at) ? "siege" : "tank",
  });
  const excluded = new Set([...litSquares, ...revealedPieces]);
  let center: Square | undefined;
  for (const square of excluded) {
    const piece = board.get(square);
    if (piece?.type === "k" && piece.color !== side) {
      center = square;
      excluded.delete(square);
      break;
    }
  }
  return { center, excluded };
}

export function recoverFromFog(openSquares: readonly Square[], prior?: CCIntel | null): CCIntel["dist"] {
  const weights = new Map(prior?.dist.filter(({ p }) => Number.isFinite(p) && p > 0).map(({ square, p }) => [square, p]));
  const dist = openSquares.map(square => ({ square, p: weights.get(square) ?? 0 }));
  let total = dist.reduce((sum, entry) => sum + entry.p, 0);
  if (!total) {
    const focus = prior && parseSquare(prior.focus);
    for (const entry of dist) {
      const { file, rank } = parseSquare(entry.square);
      const distance = focus ? Math.max(Math.abs(file - focus.file), Math.abs(rank - focus.rank)) : 0;
      entry.p = 1 / (1 + distance) ** 2;
      total += entry.p;
    }
  }
  return dist.filter(entry => entry.p > 0).map(({ square, p }) => ({ square, p: p / total }));
}

function pinpoint(square: Square): CCIntel {
  return { focus: square, strength: 100, excluded: [], dist: [{ square, p: 1 }] };
}

function condition({ center, excluded }: ReturnType<typeof vision>, prior: CCIntel): CCIntel {
  const dist = center ? pinpoint(center).dist : recoverFromFog(SQUARES.filter(at => !excluded.has(at)), prior);
  const best = dist.reduce((a, b) => b.p > a.p ? b : a, { square: prior.focus, p: 0 });
  return { focus: best.square, strength: Math.round(100 * best.p), excluded: [...excluded].sort(), dist };
}

export function recoverMlCc(snapshot: View, side: StarChessColor, prior?: CCIntel | null): CCIntel {
  return condition(vision(snapshot, side), prior ?? emptyCCIntel(side === "w" ? "b" : "w"));
}

function propagate(prior: CCIntel): CCIntel {
  const weights = new Map<Square, number>();
  const add = (square: Square, p: number) => weights.set(square, (weights.get(square) ?? 0) + p);
  for (const { square, p } of prior.dist) {
    add(square, p * STAY_PROBABILITY);
    const neighbors = NEIGHBORS.get(square)!;
    for (const next of neighbors) add(next, p * (1 - STAY_PROBABILITY) / neighbors.length);
  }
  return { ...prior, dist: [...weights].map(([square, p]) => ({ square, p })) };
}

export function seedMlCc(snapshot: View, side: StarChessColor): MlCcState {
  return { ccIntel: recoverMlCc(snapshot, side), enemyCcLives: CC_MAX_LIVES };
}

export function advanceMlCc(
  prior: MlCcState, side: StarChessColor, result: EndScTurnResult, phase: "opened" | "settled",
): MlCcState {
  const { resolved, afterB, next } = result;
  let { ccIntel, enemyCcLives } = prior;
  if (phase === "settled") {
    const before = { ...resolved.afterAttack, siegedTanks: afterB.siegedTanks };
    const sight = vision(before, side);
    const { center } = sight;
    if (center) {
      const departure = resolved.moves.find(move => move.color !== side && move.piece === "k" &&
        move.from === center && isScMoveShape("k", center, move.to));
      ccIntel = pinpoint(departure?.to ?? center);
    } else {
      ccIntel = propagate(condition(sight, ccIntel));
    }
  }
  for (const hit of [...resolved.attacks, ...resolved.pathRevealAttacks]) {
    if (hit.kind === "ccShot" && hit.color === side && hit.target !== side) {
      enemyCcLives = Math.max(0, enemyCcLives - 1);
    }
  }
  return { ccIntel: recoverMlCc(next, side, ccIntel), enemyCcLives };
}
