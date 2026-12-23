// SPEC: _spec/packages/starchess-core/gas-phase-vacancy.puml
import { expect, test } from "bun:test";
import { addScAction, beginScTurn, endScTurn, mapToPlacement, placementToMap } from "@chess-coach/starchess-core/engine";
import type { ScFenSnapshot, Square, StarChessColor } from "@chess-coach/starchess-core/engine";
import { turnCaseOutcome, TURN_QUEUES } from "./turn-corpus";
import fixture from "./fixtures/canonical-turn-resolution.json";

const flip = (square: Square): Square => `${square[0]}${9 - Number(square[1])}` as Square;
const opposite = (side: StarChessColor) => side === "w" ? "b" : "w";
const swap = <T>(pair: Record<StarChessColor, T>) => ({ w: pair.b, b: pair.w });

function mirror(s: ScFenSnapshot): ScFenSnapshot {
  const placement = mapToPlacement(new Map([...placementToMap(s.placement)].map(([at, piece]) =>
    [flip(at), { type: piece.type, color: opposite(piece.color) }] as const)));
  return {
    ...s, placement, ccLives: swap(s.ccLives), gas: swap(s.gas), gasIncome: swap(s.gasIncome),
    stored: s.stored && swap(s.stored),
    mines: s.mines?.map(m => ({ color: opposite(m.color), at: flip(m.at) })),
    siegedTanks: s.siegedTanks?.map(flip),
    specialsUsed: s.specialsUsed?.map(flip),
  };
}

const physical = (s: ScFenSnapshot) => ({
  placement: s.placement, turn: s.turn, phase: s.phase, ccLives: s.ccLives, gas: s.gas, gasIncome: s.gasIncome,
  mines: s.mines?.map(m => m.color + m.at).sort(),
  sieged: s.siegedTanks?.slice().sort(),
  used: s.specialsUsed?.slice().sort(),
});

for (const { variant } of fixture.variants) {
  test(`swapping colors and reflecting ranks preserves turn outcomes for board ${variant}`, () => {
    const mirrored = { addScAction, endScTurn, beginScTurn: (s: ScFenSnapshot) => beginScTurn(mirror(s)) };
    for (let white = 0; white < TURN_QUEUES.length; white++) {
      for (let black = 0; black < TURN_QUEUES.length; black++) {
        const label = JSON.stringify({ variant, white, black });
        const a = turnCaseOutcome({ variant, white, black });
        const b = turnCaseOutcome({ variant, white: black, black: white }, mirrored);
        expect(b.kind, label).toBe(a.kind);
        if (a.ended && b.ended) expect(physical(b.ended.next), label).toEqual(physical(mirror(a.ended.next)));
      }
    }
  }, 60_000);
}
