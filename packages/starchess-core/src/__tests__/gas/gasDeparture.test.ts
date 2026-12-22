// SPEC: _spec/packages/starchess-core/gas-phase-vacancy.puml
import { describe, expect, it } from "vitest";
import { addScAction, endScTurn, getSideVision, mapToPlacement, parseScFen, placementToMap, type ScActionInput, type ScPiece, type Square } from "../../index";
import { addScAction as addNative } from "../../engine/queue-action";
import { endScTurn as endNative } from "../../engine/resolve";

const engines = [
  { name: "product", add: addScAction, end: endScTurn },
  { name: "native", add: addNative, end: endNative },
];

for (const color of ["w", "b"] as const) {
  const enemy = color === "w" ? "b" : "w";
  const at = (square: Square): Square => color === "w" ? square : `${square[0]}${9 - Number(square[1])}` as Square;
  const placement = (units: Partial<Record<Square, "p" | "b" | "r">>, target?: Square, enemyCC: Square = "h8") => {
    const board = new Map<Square, ScPiece>([
      [at("a1"), { color, type: "k" }], [at(enemyCC), { color: enemy, type: "k" }],
    ]);
    for (const [square, type] of Object.entries(units)) board.set(at(square as Square), { color, type });
    if (target) board.set(at(target), { color: enemy, type: "n" });
    return mapToPlacement(board);
  };
  const step = (timing: "B" | "F", from: Square, to: Square): ScActionInput =>
    ({ kind: "stimStep", timing, color, from: at(from), to: at(to) });
  const move = (from: Square, to: Square): ScActionInput =>
    ({ kind: "classical", timing: "C", color, from: at(from), to: at(to) });

  describe.each(engines)(`$name Marine vacancies for ${color}`, ({ add, end }) => {
    const queue = (start: string, ...actions: ScActionInput[]) => actions.reduce(
      (snapshot, action) => add({ snapshot, action }).snapshot,
      parseScFen(`SCFEN|${start}|21|33|P|G:33:33|Q:w:;b:`),
    );

    it.each(["B", "F"] as const)("follows a departing Marine in the same %s phase", timing => {
      const start = placement({ e2: "p", e3: "p" });
      const snapshot = queue(start, step(timing, "e3", "e4"), step(timing, "e2", "e3"));
      const result = end(snapshot, { skipTurnStartChecks: true });
      const finish = placement({ e3: "p", e4: "p" });
      expect(result.afterB.placement).toBe(timing === "B" ? finish : start);
      expect(result.next.placement).toBe(finish);
      expect(timing === "B" ? result.bMoves : result.fMoves).toEqual([
        { color, piece: "p", from: at("e3"), to: at("e4") },
        { color, piece: "p", from: at("e2"), to: at("e3") },
      ]);
      expect(result.events.some(event => event.victim)).toBe(false);
    });

    it("enters a Mecha's vacated square in F after the Mecha moves in C", () => {
      const start = placement({ e2: "p", e3: "b" });
      const snapshot = queue(start, move("e3", "d4"), step("F", "e2", "e3"));
      const result = end(snapshot, { skipTurnStartChecks: true });
      expect(result.resolved.afterAll.placement).toBe(placement({ e2: "p", d4: "b" }));
      expect(result.next.placement).toBe(placement({ e3: "p", d4: "b" }));
    });

    it("takes its F step from its own C landing", () => {
      const snapshot = queue(placement({ e2: "p" }), move("e2", "e3"), step("F", "e2", "e3"));
      const result = end(snapshot, { skipTurnStartChecks: true });
      expect(result.fMoves).toEqual([{ color, piece: "p", from: at("e3"), to: at("e4") }]);
      expect(result.next.placement).toBe(placement({ e4: "p" }));
    });

    it("takes its F step on the capture file even when the original file is blocked", () => {
      const start = placement({ e2: "p", e3: "b" }, "d3");
      const snapshot = queue(start, move("e2", "d3"), step("F", "e2", "e3"));
      const result = end(snapshot, { skipTurnStartChecks: true });
      expect(result.resolved.afterAll.placement).toBe(placement({ d3: "p", e3: "b" }));
      expect(result.fMoves).toEqual([{ color, piece: "p", from: at("d3"), to: at("d4") }]);
      expect(result.next.placement).toBe(placement({ d4: "p", e3: "b" }));
    });

    it("cannot step through a stationary ally by queuing a double advance first", () => {
      const start = placement({ e2: "p", e3: "b" });
      expect(() => queue(start, move("e2", "e4"), step("F", "e2", "e3")))
        .toThrowError(expect.objectContaining({ code: "SC_SPECIAL" }));
    });

    it("admits the same follower when a distant Mecha target hides a Command Center", () => {
      for (const cc of ["a7", "b6", "h8"] as const) {
        const start = placement({ e2: "p", e3: "b" }, undefined, cc);
        const vision = getSideVision(start, color);
        expect(vision.litSquares.has(at(cc))).toBe(false);
        const snapshot = queue(start, move("e3", "a7"), step("F", "e2", "e3"));
        expect(snapshot.gas[color]).toBe(2);
        const result = end(snapshot, { skipTurnStartChecks: true });
        const vacated = !placementToMap(result.resolved.afterAll.placement).has(at("e3"));
        expect(result.fMoves).toEqual(vacated ? [{ color, piece: "p", from: at("e2"), to: at("e3") }] : []);
        if (cc === "h8") expect(vacated).toBe(true);
      }
    });

    it("a visible Command Center shot leaves the firing unit in place", () => {
      const blocked = expect.objectContaining({ code: "SC_SPECIAL" });
      const gas = step("F", "e2", "e3");
      const units = { e2: "p", e3: "b" } as const;
      expect(() => queue(placement(units, undefined, "d4"), move("e3", "d4"), gas)).toThrowError(blocked);
      expect(() => queue(placement(units, undefined, "d3"), move("e2", "d3"), gas)).toThrowError(blocked);
      const start = placement({ e2: "p" }, undefined, "d3");
      const snapshot = queue(start, move("e2", "d3"), gas);
      expect(end(snapshot, { skipTurnStartChecks: true }).fMoves)
        .toEqual([{ color, piece: "p", from: at("e2"), to: at("e3") }]);
    });

    it("counts only friendly mine vision and active siege vision at the Mecha's aim", () => {
      const start = placement({ e2: "p", e3: "b", e7: "r" }, undefined, "a7");
      const snapshot = queue(start, move("e3", "a7"));
      const action = step("F", "e2", "e3");
      const blocked = expect.objectContaining({ code: "SC_SPECIAL" });
      expect(add({ snapshot, action }).snapshot.gas[color]).toBe(2);
      expect(add({ snapshot: { ...snapshot, mines: [{ at: at("a7"), color: enemy }] }, action }).snapshot.gas[color]).toBe(2);
      expect(() => add({ snapshot: { ...snapshot, mines: [{ at: at("a7"), color }] }, action })).toThrowError(blocked);
      expect(() => add({ snapshot: { ...snapshot, siegedTanks: [at("e7")] }, action })).toThrowError(blocked);
    });

    it("keeps a Marine on its own file after shooting a Command Center on the approach rank", () => {
      const start = placement({ e6: "p" }, undefined, "d7");
      const snapshot = queue(start, move("e6", "d7"), step("F", "e6", "e7"));
      const result = end(snapshot, { skipTurnStartChecks: true });
      expect(result.fMoves).toEqual([{ color, piece: "p", from: at("e6"), to: at("e7") }]);
      expect(result.resolved.promotions).toEqual([]);
    });

    it.each(["B", "F"] as const)("rejects %s into a stationary ally", timing => {
      const start = placement({ e2: "p", e3: "b" });
      expect(() => queue(start, step(timing, "e2", "e3"))).toThrowError(expect.objectContaining({ code: "SC_SPECIAL" }));
    });

    it("rejects B when the blocker only departs in C or F", () => {
      const gas = step("B", "e2", "e3");
      const blocked = expect.objectContaining({ code: "SC_SPECIAL" });
      expect(() => queue(placement({ e2: "p", e3: "b" }), move("e3", "d4"), gas)).toThrowError(blocked);
      expect(() => queue(placement({ e2: "p", e3: "p" }), step("F", "e3", "e4"), gas)).toThrowError(blocked);
    });
  });
}
