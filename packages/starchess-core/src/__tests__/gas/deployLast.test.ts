// SPEC: _spec/packages/starchess-core/gas-phase-vacancy.puml
import { describe, expect, it } from "vitest";
import { addScAction, endScTurn, mapToPlacement, parseScFen, type ScActionInput, type ScPiece, type Square } from "../../index";
import { endWithJournal, seedCausalState } from "../../engine/causal-producer";
import { addScAction as addNativeAction } from "../../engine/queue-action";

function resolve(placement: string, orders: readonly ScActionInput[], mine = "") {
  const queue = (append: typeof addScAction) => orders.reduce(
    (snapshot, action) => append({ snapshot, action }).snapshot,
    parseScFen(`SCFEN|${placement}|21|33|P|G:33:33|B:9:9|Q:w:;b:${mine}`),
  );
  const result = endScTurn(queue(addScAction), { skipTurnStartChecks: true });
  const snapshot = queue(addNativeAction);
  const native = endWithJournal(snapshot, seedCausalState(snapshot), { skipTurnStartChecks: true });
  expect(native.result).toEqual(result);
  return native;
}

for (const color of ["w", "b"] as const) {
  const enemy = color === "w" ? "b" : "w";
  const at = (square: Square): Square => color === "w" ? square : `${square[0]}${9 - Number(square[1])}` as Square;
  const to = at("e4");
  describe(`${color} deploys at ${to}, both submission orders`, () => {
    for (const timing of ["B", "F"] as const) {
      it(`${timing} the new Tank cannot inherit the crushed Tank's siege mode`, () => {
        const placement = mapToPlacement(new Map<Square, ScPiece>([
          [at("e3"), { color, type: "k" }], [at("a8"), { color: enemy, type: "k" }],
          [to, { color: enemy, type: "r" }],
        ]));
        const { result, state } = resolve(placement, [
          { timing, kind: "deploy", color, from: at("e3"), to, unit: "r" },
          { timing, kind: "siegeMode", color: enemy, from: to },
        ]);
        expect(result.next.siegedTanks ?? []).not.toContain(to);
        expect(result.next.specialsUsed ?? []).not.toContain(to);
        expect(state.entities.find(e => e.square === to)).toMatchObject({ side: color, type: "r", tankMode: "tank" });
      });

      it.each([false, true])(`${timing} destroys both deployments, occupied and mined = %s`, occupied => {
        const one = { kind: "deploy", unit: "n", color, timing, from: at("e3"), to } as const;
        const two = { kind: "deploy", unit: "r", color: enemy, timing, from: at("e5"), to } as const;
        const board = new Map<Square, ScPiece>([
          [one.from, { color, type: "k" }], [two.from, { color: enemy, type: "k" }],
        ]);
        const cleared = mapToPlacement(board);
        if (occupied) board.set(to, { color, type: "p" });
        const start = mapToPlacement(board);
        for (const orders of [[one, two], [two, one]]) {
          const { result, journal } = resolve(start, orders, occupied ? `|M:${color}:${to}` : "");
          expect(result.afterB.placement).toBe(timing === "B" ? cleared : start);
          expect(result.next.placement).toBe(cleared);
          expect(result.next.mines ?? []).toEqual(occupied ? [{ color, at: to }] : []);
          expect(result.events.some(e => e.mineColor)).toBe(false);
          const drops = result.events.filter(e => e.kind === "deploy");
          expect(drops).toHaveLength(2);
          expect(drops.flatMap(e => e.victim ?? [])).toEqual(occupied ? [{ color, type: "p" }] : []);
          const births = journal.events.filter(e => e.kind === "unit-created");
          const deaths = journal.events.filter(e => e.kind === "unit-destroyed");
          const receipts = journal.events.filter(e => e.kind === "deployment-resolved");
          expect(births).toHaveLength(2);
          expect(receipts).toHaveLength(2);
          expect(deaths).toHaveLength(occupied ? 3 : 2);
          if (occupied) expect(deaths.find(e => e.entity.type === "p")?.entity).toMatchObject({ side: color, square: to });
          for (const [actionSeq, order] of orders.entries()) {
            const { color: side, unit: type } = order;
            expect(drops.find(e => e.color === side)).toMatchObject({ to, unit: type, collider: { color: side, type } });
            const birth = births.find(e => e.actionSeq === actionSeq)!;
            expect(birth).toMatchObject({ phase: timing, entity: { side, type, square: to } });
            expect(receipts.find(e => e.actionSeq === actionSeq)).toMatchObject({ phase: timing, side, unitId: birth.entity.id });
            const death = deaths.find(e => e.entity.id === birth.entity.id)!;
            expect(death).toMatchObject({ phase: timing, actionSeq: 1 - actionSeq, entity: birth.entity });
            expect(death.ordinal).toBeGreaterThan(birth.ordinal);
          }
        }
      });
    }

    it.each([["B", "B", true], ["F", "F", true], ["B", "F", false]] as const)(
      "ship deployed in %s against Charon in %s survives = %s", (deploy, fire, survives) => {
        const ship = { kind: "deploy", color, timing: deploy, from: at("e3"), to, unit: "q" } as const;
        const strike = { kind: "charonMissiles", color: enemy, timing: fire, from: at("d5"), to } as const;
        const board = new Map<Square, ScPiece>([
          [ship.from, { color, type: "k" }], [at("a8"), { color: enemy, type: "k" }], [strike.from, { color: enemy, type: "b" }],
        ]);
        const start = mapToPlacement(board);
        board.set(to, { color, type: "q" });
        for (const orders of [[ship, strike], [strike, ship]]) {
          const { result, journal } = resolve(start, orders);
          expect(result.afterB.placement).toBe(deploy === "B" ? mapToPlacement(board) : start);
          expect(result.next.placement).toBe(survives ? mapToPlacement(board) : start);
          const missile = result.events.find(e => e.kind === "charonMissiles");
          expect(missile).toMatchObject({ color: enemy, from: strike.from, to });
          expect(missile?.victim).toEqual(survives ? undefined : { color, type: "q" });
          expect(journal.events.filter(e => e.kind === "unit-destroyed")).toHaveLength(survives ? 0 : 1);
        }
      },
    );
  });
}
