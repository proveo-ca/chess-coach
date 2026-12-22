// SPEC: _spec/packages/starchess-core/gas-phase-vacancy.puml
import { describe, expect, it } from "vitest";
import { addScAction, endScTurn, mapToPlacement, parseScFen, type ScActionInput, type ScPiece, type Square } from "../../index";
import { addScAction as addNativeAction } from "../../engine/queue-action";
import { endWithJournal, seedCausalState } from "../../engine/causal-producer";

const cases = [
  { effect: "deploy", move: "stimStep", from: "d6", to: "d5", target: "d5", killed: true },
  { effect: "deploy", move: "tacticalJump", from: "h8", to: "d5", target: "d5", killed: true },
  { effect: "deploy", move: "tacticalJump", from: "d5", to: "h8", target: "d5", killed: false },
  { effect: "charonMissiles", move: "tacticalJump", from: "h8", to: "e4", target: "e4", killed: true },
  { effect: "charonMissiles", move: "tacticalJump", from: "e4", to: "h8", target: "e4", killed: false },
] as const;

for (const timing of ["B", "F"] as const) {
  for (const color of ["w", "b"] as const) {
    const enemy = color === "w" ? "b" : "w";
    const at = (square: Square): Square => color === "w" ? square : `${square[0]}${9 - Number(square[1])}` as Square;
    describe(`${timing} movement before ${color} specials, both submission orders`, () => {
      it("checks both Charon rays on the same board even when one volley destroys a screening ship", () => {
        const board = new Map<Square, ScPiece>([
          [at("a1"), { color, type: "k" }], [at("h1"), { color: enemy, type: "k" }],
          [at("d4"), { color, type: "b" }], [at("c3"), { color: enemy, type: "b" }],
          [at("h8"), { color, type: "q" }], [at("f6"), { color: enemy, type: "q" }],
        ]);
        const direct = { timing, color, kind: "charonMissiles", from: at("d4"), to: at("f6") } as const;
        const screened = { timing, color: enemy, kind: "charonMissiles", from: at("c3"), to: at("h8") } as const;
        const start = mapToPlacement(board);
        board.delete(at("f6"));
        for (const orders of [[direct, screened], [screened, direct]]) {
          let snapshot = parseScFen(`SCFEN|${start}|21|33|P|G:33:33|Q:w:;b:`);
          for (const action of orders) snapshot = addScAction({ snapshot, action }).snapshot;
          const result = endScTurn(snapshot, { skipTurnStartChecks: true });
          expect(result.next.placement).toEqual(mapToPlacement(board));
          expect(result.events.find(e => e.color === enemy)?.victim).toBeUndefined();
        }
      });

      it.each(cases)("$move $from→$to before $effect at $target", ({ effect, move, from, to, target, killed }) => {
        const mover: ScPiece = { color: enemy, type: move === "stimStep" ? "p" : "q" };
        const cc = at(effect === "deploy" ? "e4" : "d3");
        const board = new Map<Square, ScPiece>([
          [cc, { color, type: "k" }], [at("a8"), { color: enemy, type: "k" }], [at(from), mover],
        ]);
        if (effect === "charonMissiles") board.set(at("d5"), { color, type: "b" });
        const start = mapToPlacement(board);
        const movement: ScActionInput = { kind: move, timing, color: enemy, from: at(from), to: at(to) };
        const special: ScActionInput = effect === "deploy"
          ? { kind: effect, timing, color, from: cc, to: at(target), unit: "n" }
          : { kind: effect, timing, color, from: at("d5"), to: at(target) };

        board.delete(at(from));
        if (!killed) board.set(at(to), mover);
        if (effect === "deploy") board.set(at(target), { color, type: "n" });
        const expected = mapToPlacement(board);

        for (const orders of [[special, movement], [movement, special]]) {
          const queue = (append: typeof addScAction) => orders.reduce(
            (snapshot, action) => append({ snapshot, action }).snapshot,
            parseScFen(`SCFEN|${start}|21|33|P|G:33:33|B:8:8|Q:w:;b:`),
          );
          const result = endScTurn(queue(addScAction), { skipTurnStartChecks: true });
          expect(result.afterB.placement).toBe(timing === "B" ? expected : start);
          expect(result.next.placement).toBe(expected);
          const phase = timing === "B" ? "specialBefore" : "specialAfter";
          expect(result.events.find(e => e.kind === move)).toMatchObject({ phase, color: enemy, from: at(from), to: at(to) });
          const hit = result.events.find(e => e.kind === effect);
          expect(hit).toMatchObject({ phase, color, from: special.from, to: at(target) });
          expect(hit?.victim).toEqual(killed ? mover : undefined);
          expect(result.events.filter(e => e.victim)).toHaveLength(killed ? 1 : 0);
          expect(result.events.map(e => e.kind)).toEqual([move, effect]);
          if (effect === "deploy") expect(result.next.specialsUsed).not.toContain(at(target));

          const snapshot = queue(addNativeAction);
          const native = endWithJournal(snapshot, seedCausalState(snapshot), { skipTurnStartChecks: true });
          expect(native.result).toEqual(result);
          expect(native.journal.events.find(e => e.kind === "unit-moved")).toMatchObject({
            phase: timing, from: at(from), to: at(to), actionSeq: orders.indexOf(movement),
          });
          const losses = native.journal.events.filter(e => e.kind === "unit-destroyed");
          expect(losses).toMatchObject(killed ? [{
            phase: timing, actionSeq: orders.indexOf(special), entity: { side: enemy, type: mover.type, square: at(to) },
          }] : []);
        }
      });
    });
  }
}

it("a B Charon strike can kill the ship before its F jump", () => {
  let snapshot = parseScFen("SCFEN|k7/8/8/3B4/4q3/3K4/8/8|21|33|P|G:33:33|B:8:8|Q:w:;b:");
  for (const action of [
    { kind: "tacticalJump", timing: "F", color: "b", from: "e4", to: "h8" },
    { kind: "charonMissiles", timing: "B", color: "w", from: "d5", to: "e4" },
  ] as const) snapshot = addScAction({ snapshot, action }).snapshot;
  const result = endScTurn(snapshot, { skipTurnStartChecks: true });
  expect(result.events).toMatchObject([
    { kind: "charonMissiles", phase: "specialBefore", to: "e4", victim: { color: "b", type: "q" } },
  ]);
  expect(result.afterB.placement).toBe("k7/8/8/3B4/8/3K4/8/8");
  expect(result.next.placement).toBe(result.afterB.placement);
});
