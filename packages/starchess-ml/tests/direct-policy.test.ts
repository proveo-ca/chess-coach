// SPEC: _spec/ml-direct-policy.puml
import { expect, test } from "bun:test";
import { encodeObservation } from "@chess-coach/contracts";
import { initializeGame, openGame, seedGame } from "@chess-coach/contracts/game-session";
import { createPlanGrammar, MAX_CANDIDATE_ACTIONS } from "@chess-coach/policy";
import { addScAction } from "@chess-coach/starchess-core/engine";
import { causalBoard } from "../../contracts/tests/causal-fixture";
import { directContext, planDirect } from "../src/direct-policy";
import { HIDDEN, PARAMS, TOKENS, token } from "../src/sequence";

const initial = openGame(initializeGame()).session;
const midgame = openGame(seedGame(causalBoard([
  ["e1", "k", "w"], ["e8", "k", "b"], ["c2", "p", "w"], ["d2", "p", "w"],
  ["e2", "p", "w"], ["f2", "p", "w"],
]), { w: 12, b: 12 })).session;

function weights(features: Record<string, number>) {
  const params = new Float64Array(PARAMS);
  params[TOKENS * HIDDEN] = 1;
  for (const [feature, value] of Object.entries(features)) params[token(feature) * HIDDEN] = value;
  return params;
}

test("STOP wins ties on both sides and malformed weights fail before inference", () => {
  for (const side of ["w", "b"] as const) {
    const view = encodeObservation(initial.recipients[side].observation);
    expect(planDirect(view, new Float64Array(PARAMS))).toEqual([]);
    expect(planDirect(view, weights({ STOP: 1 }))).toEqual([]);
    expect(() => planDirect(view, new Float64Array(PARAMS - 1))).toThrow("Invalid direct policy weights");
    for (const invalid of [NaN, Infinity, -Infinity]) {
      const params = new Float64Array(PARAMS);
      params[PARAMS - 1] = invalid;
      expect(() => planDirect(view, params)).toThrow("Invalid direct policy weights");
    }
  }
});

test("the direct policy ignores all belief channels but encodes a remembered sighting", () => {
  const original = midgame.recipients.w.observation;
  const view = encodeObservation(original);
  const altered = encodeObservation({ ...original, beliefs: {
    cc: { focus: "b7", strength: 100, dist: [{ square: "b7", p: 1 }] },
    runners: [{ seenAt: "a7", seenTurn: original.turn, possible: ["a7"], confidence: 1 }],
    attackers: [{ at: "a8", piece: "r", turn: original.turn }],
    kvs: { known: 9, scouted: 2, captured: 1, gap: 8 },
  } });
  const rows = directContext(view)([]);
  expect(directContext(altered)([])).toEqual(rows);
  const params = weights({ "deploy:B": 1, classical: 0.4 });
  expect(planDirect(view, params)).toEqual(planDirect(altered, params));

  const remembered = encodeObservation({ ...original, memory: [
    { square: "a8", piece: { type: "r", color: "b" }, observedTurn: original.turn - 1 },
  ] });
  expect(directContext(remembered)([]).map(r => r.action)).toEqual(rows.map(r => r.action));
  expect(directContext(remembered)([])[0]!.features).not.toEqual(rows[0]!.features);
});

test("weights select a deployment and classical move before stopping on each seat", () => {
  const params = weights({ "deploy:B": 1, classical: 0.4 });
  for (const side of ["w", "b"] as const) {
    const view = encodeObservation(initial.recipients[side].observation);
    const plan = planDirect(view, params);
    expect(plan).toEqual(planDirect(view, params));
    expect(plan.map(action => [action.color, action.timing, action.kind])).toEqual([
      [side, "B", "deploy"], [side, "C", "classical"],
    ]);
    const result = plan.reduce((snapshot, action) => addScAction({ snapshot, action }).snapshot, initial.snapshot);
    expect(result.queue?.actions).toHaveLength(2);
  }
});

test("the legal mask checks visible mines at the actual placement square", () => {
  const parent = openGame(seedGame(causalBoard([
    ["e1", "k", "w"], ["e8", "k", "b"], ["d2", "n", "w"],
  ]), { w: 5, b: 5 })).session;
  const view = encodeObservation(parent.recipients.w.observation);
  const jump = [{ kind: "classical", timing: "C", color: "w", from: "d2", to: "c4" }] as const;
  const mine = (row: ReturnType<ReturnType<typeof directContext>>[number]) => row.action?.kind === "spiderMine";
  expect(directContext(view, ["d2"])([]).some(mine)).toBe(false);
  expect(directContext(view, ["d2"])(jump).some(mine)).toBe(true);
  expect(directContext(view, ["c4"])(jump).some(mine)).toBe(false);
  expect(directContext(view, ["h8"])([])).toEqual(directContext(view)([]));
});

test("every prefix exposes exactly STOP and grammar continuations through the full action bound", () => {
  const view = encodeObservation(midgame.recipients.w.observation);
  const grammar = createPlanGrammar(view);
  const next = directContext(view);
  const plan = planDirect(view, weights({ STOP: -1 }));
  expect(plan.length).toBe(MAX_CANDIDATE_ACTIONS);
  for (let i = 0; i <= plan.length; i++) {
    const prefix = plan.slice(0, i);
    const rows = next(prefix);
    expect(rows.map(row => row.action)).toEqual([null, ...grammar.next(prefix)]);
    expect(rows.every(row => row.features.length < 60 && row.features.every(f => f >= 0 && f < TOKENS))).toBe(true);
  }
  const result = plan.reduce((snapshot, action) => addScAction({ snapshot, action }).snapshot, midgame.snapshot);
  expect(result.queue?.actions).toHaveLength(MAX_CANDIDATE_ACTIONS);
});
