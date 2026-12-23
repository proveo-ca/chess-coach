// SPEC: _spec/packages/starchess-core/submit-turn-activity.puml, _spec/causal-journal.puml
import { describe, expect, it } from "vitest";
import { beginScTurn, endScTurn, parseScFen, placementToMap, type ScAction, type ScFenSnapshot } from "../../index";
import { endWithJournal, seedCausalState } from "../../engine/causal-producer";

function* interleave(left: ScAction[], right: ScAction[]): Generator<ScAction[]> {
  if (!left.length || !right.length) {
    yield [...left, ...right];
    return;
  }
  for (const rest of interleave(left.slice(1), right)) yield [left[0]!, ...rest];
  for (const rest of interleave(left, right.slice(1))) yield [right[0]!, ...rest];
}

function settle(snapshot: ScFenSnapshot) {
  const initial = seedCausalState(snapshot);
  const options = { skipTurnStartChecks: true };
  const product = endScTurn(snapshot, options);
  const native = endWithJournal(snapshot, initial, options);
  expect(native.result).toEqual(product);
  return { ...native, initial };
}

describe("Tank siege ownership", () => {
  for (const { scfen, color, from, to, guard, cc } of [
    {
      scfen: "SCFEN|4k2r/B1Bnp3/5P2/3b4/3R1BP1/7R/2P1PPK1/8|24|11|P|G:00:33|B:7:5|Q:w:C=h3h8,F=siegeMode:h3,F=deploy:g2:h2:p,F=stimStep:f2:f3;b:B=deploy:e8:f7:r,C=d7e5|U:d4e8g2h3|S:d4h8|M:w:;b:g5",
      color: "w", from: "h3", to: "h8", guard: "d4", cc: "e8",
    },
    {
      scfen: "SCFEN|8/2p1ppk1/7r/3r1bp1/3B4/5p2/b1bNP3/4K2R|24|11|P|G:00:33|B:5:7|Q:w:B=deploy:e1:f2:r,C=d2e4;b:C=h6h1,F=siegeMode:h6,F=deploy:g7:h7:p,F=stimStep:f7:f6|U:d5e1g7h6|S:d5h1|M:w:g4;b:",
      color: "b", from: "h6", to: "h1", guard: "d5", cc: "e1",
    },
  ] as const) {
    const start = parseScFen(scfen);
    for (const victimSieged of [true, false]) {
      for (const toggle of [true, false]) {
        const queue = start.queue!.actions.filter(a => toggle || a.kind !== "siegeMode");
        const orders = [...interleave(queue.filter(a => a.color === "w"), queue.filter(a => a.color === "b"))];
        it.each(orders.map(actions => ({ actions: actions.map((a, seq) => ({ ...a, seq })) })))(
          `Vermeer 24 → 25 ${from} × ${to}, victim siege=${victimSieged}, F=${toggle}, order %#`,
          ({ actions }) => {
            const siegedTanks = victimSieged ? [guard, to] : [guard];
            const { result, journal, state, initial } = settle({ ...start, siegedTanks, queue: { actions } });
            expect(result.afterB.siegedTanks).toEqual(siegedTanks);
            expect(placementToMap(result.resolved.afterAttack.placement).has(to)).toBe(false);
            expect(placementToMap(result.resolved.afterMove.placement).get(to)).toEqual({ color, type: "r" });
            expect(result.next.siegedTanks).toEqual(toggle ? [guard, to] : [guard]);
            expect(result.siegedThisTurn).toEqual(toggle ? [to] : []);
            expect(result.events.filter(e => e.kind === "siegeMode")).toMatchObject(
              toggle ? [{ phase: "specialAfter", from: to, color }] : [],
            );
            const attacker = initial.entities.find(e => e.square === from)!;
            expect(state.entities.find(e => e.id === attacker.id)).toMatchObject({
              square: to, tankMode: toggle ? "siege" : "tank",
            });
            expect(journal.events.filter(e => e.kind === "tank-mode-changed")).toMatchObject(toggle ? [{
              phase: "F", entityId: attacker.id, before: "tank", after: "siege",
              actionSeq: actions.find(a => a.kind === "siegeMode")!.seq,
            }] : []);
            const opened = beginScTurn(result.next);
            expect(opened.attacks).toMatchObject([{ color, from: to, to: cc, livesAfter: 0 }]);
          },
        );
      }
    }
  }

  it("follows a fog capture to g1 without inheriting the target's mode", () => {
    const { result, journal } = settle(parseScFen("SCFEN|7k/8/8/8/8/7K/8/R5r1|21|33|P|G:33:33|B:9:9|Q:w:C=a1h1;b:|S:g1"));
    expect(result.resolved.pathRevealAttacks).toMatchObject([{ pathRevealFrom: "a1", to: "g1" }]);
    expect(result.next.siegedTanks ?? []).toEqual([]);
    expect(journal.events.filter(e => e.kind === "tank-mode-changed")).toEqual([]);
  });

  it("starts a Tank promoted by capturing a sieged Tank in mobile mode", () => {
    const { result, state } = settle(parseScFen("SCFEN|k6r/6P1/8/8/8/8/8/K7|21|33|P|G:33:33|Q:w:C=g7h8r;b:|S:h8"));
    expect(result.next.siegedTanks ?? []).toEqual([]);
    expect(state.entities.find(e => e.square === "h8")).toMatchObject({ side: "w", type: "r", tankMode: "tank" });
  });

  it("cancels F when a friendly B deployment replaces its Tank", () => {
    const { result, state } = settle(parseScFen("SCFEN|7k/8/8/8/4R3/4K3/8/8|21|33|P|G:13:33|B:9:9|Q:w:B=deploy:e3:e4:r,F=siegeMode:e4;b:|S:e4"));
    expect(result.siegedThisTurn).toEqual([]);
    expect(result.next.siegedTanks ?? []).toEqual([]);
    expect(state.entities.find(e => e.square === "e4")).toMatchObject({ side: "w", type: "r", tankMode: "tank" });
  });

  it.each(["B", "F"])("clears siege when a %s jump kills its occupant", timing => {
    const { result } = settle(parseScFen(`SCFEN|7k/8/8/8/4r3/8/8/Q6K|21|33|P|G:03:33|B:9:9|Q:w:${timing}=tacticalJump:a1:e4;b:|S:e4`));
    expect(result.afterB.siegedTanks).toEqual(timing === "B" ? [] : ["e4"]);
    expect(result.next.siegedTanks ?? []).toEqual([]);
    expect(placementToMap(result.next.placement).has("e4")).toBe(false);
  });
});
