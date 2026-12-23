// SPEC: _spec/ml-challenger.puml
import { expect, test } from "bun:test";
import { addScAction, assertQueueGas, MAX_GAME_TURNS, type ScFenSnapshot } from "@chess-coach/starchess-core/engine";
import { createPlanGrammar } from "../src";
import { candidateFixture, mirroredCandidateFixture } from "./candidate-fixture";

const grammarFor = (input = candidateFixture()) => createPlanGrammar(JSON.stringify(input));
const step = { kind: "stimStep", timing: "B", color: "w", from: "d2", to: "d3" } as const;
const mine = { kind: "spiderMine", timing: "B", color: "w", from: "b1" } as const;
const move = { kind: "classical", timing: "C", color: "w", from: "d3", to: "e4" } as const;
const siege = { kind: "siegeMode", timing: "F", color: "w", from: "a1" } as const;

test("chains multiple before or after actions around one classical and stops after four actions", () => {
  const grammar = grammarFor();
  expect(grammar.next([step])).toContainEqual(mine);
  expect(grammar.next([step, mine])).toContainEqual(move);
  expect(grammar.next([step, mine, move])).toContainEqual(siege);
  expect(grammar.next([step, mine, move, siege])).toEqual([]);
  expect(grammar.next([step, move]).every(action => action.timing === "F")).toBe(true);
  expect(grammar.next([step, move, siege])).toContainEqual({ ...mine, timing: "F" });
  expect(grammar.next([siege]).every(action => action.timing === "F")).toBe(true);
});

test("validates supplied prefixes before extending them", () => {
  const grammar = grammarFor();
  expect(() => grammar.next([{ ...step, color: "b" }])).toThrow();
  expect(() => grammar.next([step, move, mine])).toThrow();
  expect(() => grammar.next([step, siege, move])).toThrow();
  expect(() => grammar.next([step, step])).toThrow();
  expect(() => grammar.next([move])).toThrow();
  expect(() => grammar.next([step, move, move])).toThrow();
  expect(() => grammar.next([step, { ...move, promotion: "q" }])).toThrow();
  expect(() => grammar.next([step, mine, move, siege, mine])).toThrow();
  expect(grammar.next([{ to: "d3", from: "d2", kind: "stimStep", color: "w", timing: "B" }])).toEqual(grammar.next([step]));
});

test("applies remaining gas and mineral limits to the entire prefix", () => {
  const input = candidateFixture();
  input.own.gas = 1;
  input.own.minerals = 1;
  const grammar = grammarFor(input);
  expect(grammar.next([]).filter(a => a.kind === "deploy").map(a => a.unit)).toContain("p");
  expect(grammar.next([]).every(a => a.kind !== "deploy" || a.unit === "p")).toBe(true);
  expect(grammar.next([step]).every(a => a.kind === "classical")).toBe(true);
  expect(grammar.next([step, move])).toEqual([]);
  expect(() => grammar.next([step, mine])).toThrow();
  expect(() => grammar.next([{ kind: "deploy", color: "w", timing: "B", from: "e1", to: "e2", unit: "n" }])).toThrow();
});

test("terminal observations cannot expand", () => {
  const input = candidateFixture("4k3/8/8/8/8/8/8/4K3");
  input.turn = MAX_GAME_TURNS;
  expect(grammarFor(input).next([])).toEqual([]);
  input.turn = 21;
  input.own.ccLives = 0;
  expect(grammarFor(input).next([])).toEqual([]);
});

test("requires a promotion after rewriting a classical Marine advance by the gas vector", () => {
  const input = candidateFixture("4k3/8/3P4/8/8/8/8/4K3");
  for (const seat of [input, mirroredCandidateFixture(input)]) {
    const grammar = grammarFor(seat);
    const before = grammar.next([]).find(action => action.kind === "stimStep" && action.timing === "B")!;
    const rewritten = grammar.next([before]).filter(a => a.kind === "classical").filter(a => a.from === before.from && a.to[0] === "d");
    expect(rewritten.map(a => a.promotion)).toEqual(["n", "b", "r", "q"]);
    expect(() => grammar.next([before, { ...rewritten[0]!, promotion: undefined }])).toThrow();
  }
});

test("restricts jumps and deployments to visible squares without consulting hidden state", () => {
  const input = candidateFixture();
  const grammar = grammarFor(input);
  const unknown = new Set(input.cells.filter(cell => cell.visibility === "unknown").map(cell => cell.square));
  expect(unknown.has("a8")).toBe(true);
  for (const action of grammar.next([])) {
    if (action.kind === "tacticalJump" || action.kind === "deploy") expect(unknown.has(action.to)).toBe(false);
  }
  expect(() => grammar.next([{ kind: "tacticalJump", timing: "B", color: "w", from: "d1", to: "a8" }])).toThrow();
  input.memory.unshift({ square: "a8", piece: { color: "b", type: "p" }, observedTurn: 1 });
  expect(grammarFor(input).next([])).toEqual(grammar.next([]));
});

test("both recipients can queue every generated first action and each continuation after gas", () => {
  const input = candidateFixture();
  for (const seat of [input, mirroredCandidateFixture(input)]) {
    const grammar = grammarFor(seat);
    const snapshot: ScFenSnapshot = {
      placement: seat.side === "w" ? "4k2q/8/8/8/8/8/3P4/RNBQK3" : "rnbqk3/3p4/8/8/8/8/8/4K2Q",
      phase: "P", turn: seat.turn, ccLives: { w: 3, b: 3 }, gas: { w: 3, b: 3 },
      gasIncome: { w: 3, b: 3 }, queue: { actions: [] },
    };
    const options = grammar.next([]);
    expect(new Set(options.map(action => action.kind)).size).toBe(7);
    for (const action of options) {
      expect(action.color).toBe(seat.side);
      const first = addScAction({ snapshot, action }).snapshot;
      assertQueueGas(first);
      if (action.kind !== "stimStep") continue;
      for (const next of grammar.next([action])) assertQueueGas(addScAction({ snapshot: first, action: next }).snapshot);
    }
  }
});
