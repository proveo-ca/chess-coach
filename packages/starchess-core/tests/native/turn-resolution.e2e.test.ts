// SPEC: _spec/turn-resolution.puml
import { expect, test } from "bun:test";
import { addScAction, beginScTurn, createCanonicalGame, endScTurn, placementToMap } from "@chess-coach/starchess-core/engine";
import type { ScActionInput, ScFenSnapshot } from "@chess-coach/starchess-core/engine";
import { endWithJournal, seedCausalState } from "@chess-coach/starchess-core/causal-producer";

test("both seats submit to one common opened board and settle through actual B/C/F kernels", () => {
  const initial = createCanonicalGame();
  const began = beginScTurn(initial.snapshot);
  let snapshot = began.next;
  snapshot = addScAction({ snapshot, action: { kind: "stimStep", timing: "B", color: "w", from: "e2", to: "e3" } }).snapshot;
  snapshot = addScAction({ snapshot, action: { kind: "classical", timing: "C", color: "w", from: "e2", to: "e4" } }).snapshot;
  snapshot = addScAction({ snapshot, action: { kind: "classical", timing: "C", color: "b", from: "e7", to: "e5" } }).snapshot;
  const accepted = structuredClone(snapshot);
  const ended = endScTurn(snapshot, { skipTurnStartChecks: true });
  expect(snapshot).toEqual(accepted);
  expect(ended.bMoves).toEqual([{ piece: "p", color: "w", from: "e2", to: "e3" }]);
  expect(ended.resolved.moveCollisions).toHaveLength(2);
  const board = placementToMap(ended.next.placement);
  expect(board.has("e5")).toBe(false);
  expect(board.has("e7")).toBe(false);
  expect(ended.next.turn).toBe(1);
  expect(ended.next.ccLives).toEqual({ w: 3, b: 3 });
  expect(ended.queue).toHaveLength(3);
});

test("adjacent Tanks truncated onto each other's origins collide head-on before reaching the mines", () => {
  let snapshot: ScFenSnapshot = {
    placement: "4k3/8/8/8/3Rr3/8/8/4K3", phase: "P", turn: 21,
    ccLives: { w: 3, b: 3 }, gas: { w: 3, b: 3 }, gasIncome: { w: 3, b: 3 },
    mines: [{ color: "b", at: "g4" }, { color: "w", at: "c4" }], queue: { actions: [] },
  };
  snapshot = addScAction({ snapshot, action: { kind: "classical", timing: "C", color: "w", from: "d4", to: "g4" } }).snapshot;
  snapshot = addScAction({ snapshot, action: { kind: "classical", timing: "C", color: "b", from: "e4", to: "c4" } }).snapshot;
  const { result } = endWithJournal(snapshot, seedCausalState(snapshot), { skipTurnStartChecks: true });
  expect(result.resolved.moveCollisions.map(hit => hit.to)).toEqual(["d4", "d4"]);
  expect(result.next.placement).toBe("4k3/8/8/8/8/8/8/4K3");
  expect(result.next.mines).toEqual(snapshot.mines);
});

for (const tank of ["w", "b"] as const) {
  test(`a ${tank} Tank lands on the vacated origin of a newly deployed Hoverbike without capturing it`, () => {
    const bike = tank === "w" ? "b" : "w";
    const from = tank === "w" ? "f2" : "f7";
    const target = tank === "w" ? "f8" : "f1";
    const spawn = tank === "w" ? "f7" : "f2";
    const hop = tank === "w" ? "g5" : "g4";
    let snapshot: ScFenSnapshot = {
      placement: tank === "w" ? "4k3/4p3/4p3/4p3/3P4/8/4RR2/3RKR2" : "3rkr2/4rr2/8/3p4/4P3/4P3/4P3/4K3",
      phase: "P", turn: 35, ccLives: { w: 2, b: 2 }, gas: { w: 3, b: 3 }, gasIncome: { w: 3, b: 3 },
      mines: [{ color: bike, at: target }], queue: { actions: [] },
    };
    const actions: ScActionInput[] = [
      { kind: "deploy", timing: "B", color: tank, from: tank === "w" ? "e1" : "e8", to: tank === "w" ? "e2" : "e7", unit: "b" },
      { kind: "classical", timing: "C", color: tank, from, to: target },
      { kind: "deploy", timing: "B", color: bike, from: bike === "w" ? "e1" : "e8", to: spawn, unit: "n" },
      { kind: "classical", timing: "C", color: bike, from: spawn, to: hop },
    ];
    for (const action of actions) snapshot = addScAction({ snapshot, action }).snapshot;
    const options = { skipTurnStartChecks: true };
    const { result, journal } = endWithJournal(snapshot, seedCausalState(snapshot), options);
    expect(result).toEqual(endScTurn(snapshot, options));
    expect(result.resolved.moveCollisions).toEqual([]);
    expect(result.next.mines).toEqual(snapshot.mines);
    const board = placementToMap(result.next.placement);
    expect(board.get(spawn)).toEqual({ type: "r", color: tank });
    expect(board.get(hop)).toEqual({ type: "n", color: bike });
    expect(journal.events.filter(event => event.phase === "C-move" && event.kind !== "visibility")).toMatchObject([
      { kind: "unit-moved", from: spawn, to: hop },
      { kind: "unit-moved", from, to: spawn },
    ]);
  });
}
