// SPEC: _spec/ml-cc-tracking.puml
import { expect, test } from "bun:test";
import { decodeObservation, encodeObservation } from "@chess-coach/contracts";
import { beginScTurn, type ScActionInput, type ScFenSnapshot, type Square } from "@chess-coach/starchess-core/engine";
import { causalBoard, causalRun } from "../../contracts/tests/causal-fixture";
import { advanceMlCc, recoverFromFog, recoverMlCc, seedMlCc } from "../src/cc-tracking";
import { createObservationHistory } from "../src/observation-history";
import { observeMlParent, policyContext } from "../src/context";

const retreat = (to: Square, from: Square = "c6"): ScActionInput =>
  ({ kind: "classical", timing: "C", color: "b", from, to });

function step(opening: ScFenSnapshot, actions: ScActionInput[]) {
  const { ended } = causalRun(opening, actions);
  return { actions: ended.result.queue, next: { ...ended.result.next, stored: opening.stored } };
}

test("a visible departure into fog fixes its direction and a hidden step expands by one square", () => {
  const opening = causalBoard([["e1", "k", "w"], ["c4", "p", "w"], ["c6", "k", "b"]]);
  const tracker = createObservationHistory();
  function branch(to: "b7" | "d7") {
    const first = step(opening, [retreat(to)]);
    const second = step(first.next, [retreat("c8", to)]);
    const one = tracker.observe(beginScTurn(first.next).next, "w", opening.stored!, { opening, turns: [first] });
    expect(one?.ccIntel.dist).toEqual([{ square: to, p: 1 }]);
    expect(decodeObservation(one!.observationJson).cells.find(c => c.square === to)?.visibility).toBe("unknown");
    const ranked = policyContext(first.next, { side: "w", bank: opening.stored!, ...one });
    expect(decodeObservation(ranked.observationJson).beliefs.cc.dist).toEqual(one!.ccIntel.dist);
    const obs = tracker.observe(beginScTurn(second.next).next, "w", opening.stored!, { opening, turns: [first, second] });
    expect(obs?.ccIntel.focus).toBe(to);
    expect(obs?.ccIntel.dist.find(c => c.square === to)?.p).toBeCloseTo(0.75 / (1 - 0.25 / 8));
    expect(obs?.ccIntel.dist.find(c => c.square === "c8")?.p).toBeGreaterThan(0);
    expect(obs?.ccIntel.excluded).toContain("c6");
    return obs!;
  }
  const left = branch("b7");
  const right = branch("d7");
  expect(left.ccIntel.dist.map(c => c.square)).toEqual(["a6", "a7", "a8", "b6", "b7", "b8", "c7", "c8"]);
  expect(right.ccIntel.dist.map(c => c.square)).toEqual(["c7", "c8", "d6", "d7", "d8", "e6", "e7", "e8"]);
});

test("equal opening, cursor and parent with different witnessed paths never reuse a stale direction", () => {
  const opening = causalBoard([["e1", "k", "w"], ["c4", "p", "w"], ["c6", "k", "b"]]);
  const tracker = createObservationHistory();
  for (const to of ["b7", "d7"] as const) {
    const first = step(opening, [retreat(to)]);
    const second = step(first.next, [retreat("c8", to)]);
    const ctx = tracker.observe(beginScTurn(second.next).next, "w", opening.stored!, { opening, turns: [first, second] });
    expect(ctx?.ccIntel.focus).toBe(to);
  }
});

test("Black sees White retreat from c3 towards b2 only when its own Marine lights the origin", () => {
  const track = (scout: Square) => {
    const opening = causalBoard([["e8", "k", "b"], [scout, "p", "b"], ["c3", "k", "w"]]);
    const turn = step(opening, [{ kind: "classical", timing: "C", color: "w", from: "c3", to: "b2" }]);
    const observed = createObservationHistory().observe(beginScTurn(turn.next).next, "b", opening.stored!, { opening, turns: [turn] });
    return observed?.ccIntel.dist;
  };
  expect(track("c5")).toEqual([{ square: "b2", p: 1 }]);
  expect(track("c6")?.length).toBeGreaterThan(1);
});

test("losing a scout before movement hides the retreat and expires old empty squares", () => {
  const opening = causalBoard([["e1", "k", "w"], ["b5", "p", "w"], ["c6", "k", "b"]]);
  const initial = seedMlCc(opening, "w");
  expect(initial.ccIntel.dist).toEqual([{ square: "c6", p: 1 }]);
  expect(initial.ccIntel.excluded).toContain("b7");
  const run = (to: Square) => {
    const { ended } = causalRun(opening, [
      { kind: "deploy", timing: "B", color: "b", from: "c6", to: "b5", unit: "p" },
      retreat(to),
    ]);
    return advanceMlCc(initial, "w", ended.result, "settled");
  };
  const left = run("b7");
  expect(left).toEqual(run("d7"));
  expect(left.ccIntel.excluded).not.toContain("b7");
  expect(left.ccIntel.dist.map(c => c.square)).toContain("b7");
  expect(left.ccIntel.dist).toHaveLength(9);
});

test("the Mecha arriving at c4 only sees c6 after the hidden retreat", () => {
  const opening = causalBoard([["e1", "k", "w"], ["e2", "b", "w"], ["c4", "p", "b"], ["c6", "k", "b"]]);
  const run = (to: Square) => {
    const turn = step(opening, [retreat(to), { kind: "classical", timing: "C", color: "w", from: "e2", to: "c4" }]);
    return createObservationHistory().observe(beginScTurn(turn.next).next, "w", opening.stored!, { opening, turns: [turn] });
  };
  const left = run("b7");
  expect(left?.ccIntel.excluded).toContain("c6");
  expect(left?.ccIntel.excluded).not.toContain("b7");
  expect(left).toEqual(run("d7"));
});

test("only owned mine light or a sieged friendly Tank reveals the origin", () => {
  const seen = (opts: Partial<ScFenSnapshot>) => {
    const opening = causalBoard([["e1", "k", "w"], ["c2", "r", "w"], ["c6", "k", "b"]], opts);
    const { ended } = causalRun(opening, [retreat("b7")]);
    return advanceMlCc(seedMlCc(opening, "w"), "w", ended.result, "settled").ccIntel.dist;
  };
  expect(seen({ mines: [{ at: "c6", color: "w" }] })).toEqual([{ square: "b7", p: 1 }]);
  expect(seen({ siegedTanks: ["c2"] })).toEqual([{ square: "b7", p: 1 }]);
  expect(seen({ mines: [{ at: "c6", color: "b" }] })).toEqual(seen({}));
  expect(seen({}).length).toBeGreaterThan(1);
});

test("recovery ignores stale exclusions, rejects visible non-CCs, and produces a valid observation", () => {
  const snapshot = causalBoard([["e1", "k", "w"], ["e2", "p", "b"], ["c6", "k", "b"]]);
  const stale = { focus: "e2", strength: 100, excluded: ["c6"], dist: [{ square: "e2", p: 1 }] } as const;
  const ccIntel = recoverMlCc(snapshot, "w", stale);
  expect(ccIntel.dist.map(c => c.square)).not.toContain("e2");
  expect(ccIntel.dist.map(c => c.square)).toContain("c6");
  expect(Number.isInteger(ccIntel.strength)).toBe(true);
  expect(recoverFromFog(["c6"], stale)).toEqual([{ square: "c6", p: 1 }]);
  const encoded = observeMlParent(snapshot, { side: "w", bank: snapshot.stored!, ccIntel });
  const observation = decodeObservation(encoded);
  expect(observation.beliefs.cc.dist).toEqual(ccIntel.dist);
  expect(encodeObservation(observation)).toBe(encoded);
  const lit = { ...snapshot, mines: [{ color: "w", at: "c6" }] } as const;
  expect(recoverMlCc(lit, "w", ccIntel).dist).toEqual([{ square: "c6", p: 1 }]);
});

test("own path-reveal and turn-opening shots each decrement once without trusting enemy HP", () => {
  const opening = causalBoard([["e1", "k", "w"], ["a1", "r", "w"], ["a6", "k", "b"]]);
  const initial = seedMlCc(opening, "w");
  const damaged = { ...opening, ccLives: { w: 3, b: 1 } };
  expect(initial).toEqual(seedMlCc(damaged, "w"));
  const { ended } = causalRun(opening, [{ kind: "classical", timing: "C", color: "w", from: "a1", to: "a8" }]);
  const settled = advanceMlCc(initial, "w", ended.result, "settled");
  expect(settled.enemyCcLives).toBe(2);
  const chip = beginScTurn(ended.result.next).asResolve!;
  const opened = advanceMlCc(settled, "w", chip, "opened");
  expect(opened.enemyCcLives).toBe(1);
  const black = seedMlCc(ended.result.next, "b");
  expect(advanceMlCc(black, "b", chip, "opened")).toEqual(black);
});
