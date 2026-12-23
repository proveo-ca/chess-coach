// SPEC: _spec/packages/starchess-core/gas-phase-vacancy.puml
import { describe, expect, it } from "vitest";
import { addScAction, endScTurn, mapToPlacement, parseQueueField, parseScFen, placementToMap, type ScActionInput, type Square } from "../../index";
import { addScAction as addNativeAction } from "../../engine/queue-action";
import { endWithJournal, seedCausalState } from "../../engine/causal-producer";

const contacts = [
  { placement: "k6q/8/8/8/4P3/8/8/K7", white: "e4", black: "h8", to: "e5" },
  { placement: "k7/8/8/4p3/8/8/8/K6Q", white: "h1", black: "e5", to: "e4" },
  { placement: "k6q/8/8/8/8/8/8/K6Q", white: "h1", black: "h8", to: "e5" },
] as const;

it.each(["B", "F"] as const)("rejects a same-side %s jump and Extra Step independently of gas", timing => {
  const seed = parseScFen("SCFEN|k7/8/8/8/8/8/4P3/K6Q|21|33|P|G:33:33|Q:w:;b:");
  const ship = { kind: "tacticalJump", timing, color: "w", from: "h1", to: "e3" } as const;
  const step = { kind: "stimStep", timing, color: "w", from: "e2", to: "e3" } as const;
  for (const [one, two] of [[ship, step], [step, ship]] as const) {
    for (const append of [addScAction, addNativeAction]) {
      const snapshot = append({ snapshot: seed, action: one }).snapshot;
      expect(() => append({ snapshot, action: two })).toThrowError(expect.objectContaining({ code: "SC_GAS" }));
      expect(snapshot.queue?.actions).toHaveLength(1);
    }
    const entries = [one, two].map(a => `${timing}=${a.kind}:${a.from}:${a.to}`).join(",");
    expect(() => parseQueueField(`Q:w:${entries};b:`)).toThrowError(expect.objectContaining({ code: "SC_QUEUE_SHAPE" }));
  }
});

it("checks the F landing after a Marine capture even when the classical action comes last", () => {
  expect(() => parseQueueField("Q:w:F=stimStep:e2:e3,F=tacticalJump:h1:d4,C=e2d3;b:"))
    .toThrowError(/cannot jump and step onto d4/);
  expect(() => parseQueueField("Q:w:F=stimStep:e2:e3;b:F=tacticalJump:h8:e3")).not.toThrow();
});

for (const color of ["w", "b"] as const) {
  const enemy = color === "w" ? "b" : "w";
  const at = (s: Square) => color === "w" ? s : `${s[0]}${9 - Number(s[1])}` as Square;
  it(`keeps the ${color} Marine on its C landing when two F jumps collide above it`, () => {
    const to = at("e4");
    const c = { kind: "classical", timing: "C", color, from: at("e2"), to } as const;
    const home = { kind: "tacticalJump", timing: "F", color, from: at("h1"), to } as const;
    const away = { kind: "tacticalJump", timing: "F", color: enemy, from: at("h8"), to } as const;
    const board = placementToMap("k7/8/8/8/8/8/8/K7");
    board.set(c.from, { color, type: "p" });
    board.set(home.from, { color, type: "q" });
    board.set(away.from, { color: enemy, type: "q" });
    const seed = parseScFen(`SCFEN|${mapToPlacement(board)}|21|33|P|G:33:33|Q:w:;b:`);
    const expected = placementToMap("k7/8/8/8/8/8/8/K7");
    expected.set(to, { color, type: "p" });
    for (const orders of [[c, home, away], [away, c, home]]) {
      const queue = (append: typeof addScAction) => orders.reduce(
        (snapshot, action) => append({ snapshot, action }).snapshot, seed);
      const result = endScTurn(queue(addScAction), { skipTurnStartChecks: true });
      expect(result.next.placement).toBe(mapToPlacement(expected));
      expect(result.next.specialsUsed).toBeUndefined();
      const jumps = result.events.filter(e => e.kind === "tacticalJump");
      expect(jumps).toHaveLength(2);
      for (const ship of [home, away]) {
        expect(jumps.find(e => e.from === ship.from)).toMatchObject({
          phase: "specialAfter", to, victim: { type: "q", color: ship.color },
        });
      }
      const snapshot = queue(addNativeAction);
      const native = endWithJournal(snapshot, seedCausalState(snapshot), { skipTurnStartChecks: true });
      expect(native.result).toEqual(result);
      const deaths = native.journal.events.filter(e => e.kind === "unit-destroyed");
      expect(deaths.map(e => e.entity.type)).toEqual(["q", "q"]);
      expect(deaths[0]!.group).toBe(deaths[1]!.group);
    }
  });

  it(`blocks the ${color} Extra Step at an ally's C landing even when an enemy F jump clears it`, () => {
    const board = placementToMap("k7/8/8/8/8/8/8/K7");
    const to = at("e4");
    const from = at("e3");
    const c = { kind: "classical", timing: "C", color, from: at("c3"), to } as const;
    const jump = { kind: "tacticalJump", timing: "F", color: enemy, from: at("h8"), to } as const;
    const blocked = { kind: "stimStep", timing: "F", color, from, to } as const;
    board.set(from, { type: "p", color });
    const expected = mapToPlacement(board);
    board.set(c.from, { type: "n", color });
    board.set(jump.from, { type: "q", color: enemy });
    const seed = parseScFen(`SCFEN|${mapToPlacement(board)}|21|33|P|G:33:33|Q:w:;b:`);
    for (const orders of [[c, blocked, jump], [jump, c, blocked]]) {
      const queue = (append: typeof addScAction) => orders.reduce(
        (snapshot, action) => append({ snapshot, action }).snapshot, seed);
      const result = endScTurn(queue(addScAction), { skipTurnStartChecks: true });
      expect(result.next.placement).toBe(expected);
      expect(result.next.specialsUsed).toEqual([from]);
      expect(result.events.filter(e => e.phase === "specialAfter")).toMatchObject([
        { kind: jump.kind, from: jump.from, to, color: enemy, victim: { type: "n", color }, collider: { type: "q", color: enemy } },
      ]);
      const snapshot = queue(addNativeAction);
      const native = endWithJournal(snapshot, seedCausalState(snapshot), { skipTurnStartChecks: true });
      expect(native.result).toEqual(result);
      expect(native.journal.events.filter(e => e.kind === "unit-destroyed")).toHaveLength(2);
    }
  });
}

for (const timing of ["B", "F"] as const) {
  describe(`opposing gas movers share a landing in ${timing}`, () => {
    it.each(contacts)("$white and $black collide on $to before a mine detonates", ({ placement, white, black, to }) => {
      const w: ScActionInput = { timing, color: "w", kind: white === "h1" ? "tacticalJump" : "stimStep", from: white, to };
      const b: ScActionInput = { timing, color: "b", kind: black === "h8" ? "tacticalJump" : "stimStep", from: black, to };
      for (const orders of [[w, b], [b, w]]) {
        let snapshot = parseScFen(`SCFEN|${placement}|21|33|P|G:33:33|Q:w:;b:|M:b:${to}`);
        for (const action of orders) snapshot = addScAction({ snapshot, action }).snapshot;
        const result = endScTurn(snapshot, { skipTurnStartChecks: true });
        expect(result.next.placement).toBe("k7/8/8/8/8/8/8/K7");
        expect(result.next.specialsUsed).toBeUndefined();
        expect(result.next.mines).toEqual([{ at: to, color: "b" }]);
        expect(result.events).toHaveLength(2);
        for (const action of orders) {
          const event = result.events.find(e => e.color === action.color);
          expect(event).toMatchObject({ from: action.from, to, kind: action.kind,
            victim: { type: action.kind === "tacticalJump" ? "q" : "p", color: action.color } });
          expect(event?.mineColor).toBeUndefined();
        }
        const native = endWithJournal(snapshot, seedCausalState(snapshot), { skipTurnStartChecks: true });
        expect(native.result).toEqual(result);
        const deaths = native.journal.events.filter(e => e.kind === "unit-destroyed");
        expect(deaths).toHaveLength(2);
        expect(deaths[0]!.group).toBe(deaths[1]!.group);
      }
    });
  });
}
