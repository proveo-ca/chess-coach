// SPEC: _spec/packages/starchess-core/gas-phase-vacancy.puml
import { describe, expect, it } from "vitest";
import { addScAction, beginScTurn, endScTurn, mapToPlacement, parseScFen, placementToMap, sq, type ScActionInput } from "../../index";

function settle(fen: string, actions: readonly ScActionInput[]) {
  let snapshot = beginScTurn(parseScFen(fen)).next;
  for (const action of actions) snapshot = addScAction({ snapshot, action }).snapshot;
  return endScTurn(snapshot, { skipTurnStartChecks: true });
}

describe("opposing Marine gas steps into the same empty square", () => {
  it.each(["B", "F"] as const)("clears every reachable shared landing in %s for either queue order", timing => {
    for (let file = 0; file < 8; file++) {
      const ccOnly = file < 4 ? "7k/8/8/8/8/8/8/7K" : "k7/8/8/8/8/8/8/K7";
      for (let rank = 2; rank <= 7; rank++) {
        const to = sq(file, rank)!;
        const white = { kind: "stimStep", timing, color: "w", from: sq(file, rank - 1)!, to } as const;
        const black = { kind: "stimStep", timing, color: "b", from: sq(file, rank + 1)!, to } as const;
        const board = placementToMap(ccOnly);
        for (const step of [white, black]) board.set(step.from, { type: "p", color: step.color });
        for (const queue of [[white, black], [black, white]]) {
          const result = settle(`SCFEN|${mapToPlacement(board)}|1|33|P|G:11:11|Q:w:;b:`, queue);
          expect(result.next.placement, `landing on ${to}`).toBe(ccOnly);
          expect(result.events.filter(event => event.victim)).toHaveLength(2);
          expect(result.next.specialsUsed).toBeUndefined();
        }
      }
    }
  });

  it.each(["b", "w"] as const)("turn 3 of sc-mxz3udz4-r9mc8su kills both Marines before C, %s queued first", first => {
    const black = [
      { kind: "stimStep", timing: "B", color: "b", from: "d7", to: "d6" },
      { kind: "classical", timing: "C", color: "b", from: "e8", to: "f7" },
    ] as const;
    const white = [
      { kind: "stimStep", timing: "B", color: "w", from: "d5", to: "d6" },
      { kind: "classical", timing: "C", color: "w", from: "d5", to: "d6" },
    ] as const;
    const result = settle(
      "SCFEN|4k3/2pp4/5p2/3Pp3/4P3/b7/2P2P2/3NK3|2|33|P|G:00:11|B:2:2|Q:w:;b:|U:d5f6",
      first === "b" ? [...black, ...white] : [...white, ...black],
    );
    expect(result.afterB.placement).toBe("4k3/2p5/5p2/4p3/4P3/b7/2P2P2/3NK3");
    expect(result.resolved.moves).toEqual([{ piece: "k", color: "b", from: "e8", to: "f7" }]);
    expect(result.next.placement).toBe("8/2p2k2/5p2/4p3/4P3/b7/2P2P2/3NK3");
    expect(result.events.filter(event => event.phase === "specialBefore")).toMatchObject([
      { kind: "stimStep", color: "w", from: "d5", to: "d6", victim: { type: "p", color: "w" } },
      { kind: "stimStep", color: "b", from: "d7", to: "d6", victim: { type: "p", color: "b" } },
    ]);
  });

  it("collides at e5 in F using both Marines' actual classical landings", () => {
    const result = settle("SCFEN|7k/4p3/8/8/8/8/4P3/K7|0|33|P|G:11:11|Q:w:;b:", [
      { kind: "classical", timing: "C", color: "b", from: "e7", to: "e6" },
      { kind: "stimStep", timing: "F", color: "b", from: "e7", to: "e6" },
      { kind: "classical", timing: "C", color: "w", from: "e2", to: "e4" },
      { kind: "stimStep", timing: "F", color: "w", from: "e2", to: "e3" },
    ]);
    expect(result.resolved.afterMove.placement).toBe("7k/8/4p3/8/4P3/8/8/K7");
    expect(result.next.placement).toBe("7k/8/8/8/8/8/8/K7");
    expect(result.events.filter(event => event.phase === "specialAfter")).toMatchObject([
      { kind: "stimStep", color: "w", from: "e4", to: "e5", victim: { type: "p", color: "w" } },
      { kind: "stimStep", color: "b", from: "e6", to: "e5", victim: { type: "p", color: "b" } },
    ]);
  });

  it.each(["B", "F"] as const)("resolves collision before mine contact in %s", timing => {
    for (const color of ["w", "b"] as const) {
      const result = settle(`SCFEN|7k/8/4p3/8/4P3/8/8/K7|0|33|P|G:11:11|Q:w:;b:|M:${color}:e5`, [
        { kind: "stimStep", timing, color: "w", from: "e4", to: "e5" },
        { kind: "stimStep", timing, color: "b", from: "e6", to: "e5" },
      ]);
      expect(result.next.placement).toBe("7k/8/8/8/8/8/8/K7");
      expect(result.next.mines).toEqual([{ color, at: "e5" }]);
      expect(result.events.some(event => event.mineColor)).toBe(false);
      expect(result.events.filter(event => event.victim)).toHaveLength(2);
    }
  });

  it("keeps the new Hoverbike's own order from the fallen Marine's origin", () => {
    const result = settle("SCFEN|7k/8/4p3/8/3KP3/8/8/8|21|33|P|G:33:33|B:9:9|Q:w:;b:", [
      { kind: "stimStep", timing: "B", color: "w", from: "e4", to: "e5" },
      { kind: "deploy", timing: "B", color: "w", from: "d4", to: "e4", unit: "n" },
      { kind: "classical", timing: "C", color: "w", from: "e4", to: "f6" },
      { kind: "stimStep", timing: "B", color: "b", from: "e6", to: "e5" },
    ]);
    expect(result.afterB.placement).toBe("7k/8/8/8/3KN3/8/8/8");
    expect(result.resolved.moves).toEqual([{ piece: "n", color: "w", from: "e4", to: "f6" }]);
    expect(result.next.placement).toBe("7k/8/5N2/8/3K4/8/8/8");
  });

  it.each(["b", "w"] as const)("allows the follower into e4 without inheriting the dead Marine's C, %s first", first => {
    const black = { kind: "stimStep", timing: "B", color: "b", from: "e6", to: "e5" } as const;
    const white = [
      { kind: "stimStep", timing: "B", color: "w", from: "e4", to: "e5" },
      { kind: "stimStep", timing: "B", color: "w", from: "e3", to: "e4" },
      { kind: "classical", timing: "C", color: "w", from: "e4", to: "e5" },
    ] as const;
    const result = settle(
      "SCFEN|7k/8/4p3/8/4P3/4P3/8/K7|21|33|P|G:33:33|Q:w:;b:",
      first === "b" ? [black, ...white] : [...white, black],
    );
    expect(result.afterB.placement).toBe("7k/8/8/8/4P3/8/8/K7");
    expect(result.resolved.moves).toEqual([]);
    expect(result.next.placement).toBe(result.afterB.placement);
    expect(result.next.specialsUsed).toEqual(["e4"]);
  });

  it("blocks a later F step at the B survivor instead of merging the phases", () => {
    const result = settle("SCFEN|7k/8/4p3/8/4P3/8/8/K7|0|33|P|G:11:11|Q:w:;b:", [
      { kind: "stimStep", timing: "F", color: "w", from: "e4", to: "e5" },
      { kind: "stimStep", timing: "B", color: "b", from: "e6", to: "e5" },
    ]);
    expect(result.next.placement).toBe("7k/8/8/4p3/4P3/8/8/K7");
    expect(result.fMoves).toEqual([]);
    expect(result.events.some(event => event.victim)).toBe(false);
  });
});
