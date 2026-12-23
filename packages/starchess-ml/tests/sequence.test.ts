// SPEC: _spec/ml-challenger.puml
import { test, expect } from "bun:test";
import { initializeGame, openGame } from "../../contracts/src/game-session";
import { planKey } from "../../contracts/src/plan";
import { addScAction } from "../../starchess-core/src/engine";
import { PARAMS, sequencePlans } from "../src/sequence";

const session = openGame(initializeGame()).session;
const weights = new Float64Array(PARAMS);
test("STOP and complete plans stay unique, ordered, repeatable and admissible on either seat", () => {
  for (const side of ["w", "b"] as const) {
    const view = JSON.stringify(session.recipients[side].observation);
    const beam = sequencePlans(view, weights, 8);
    expect(beam).toEqual(sequencePlans(view, weights, 8));
    expect(beam[0]!.plan).toEqual([]);
    expect(new Set(beam.map(n => planKey(n.plan))).size).toBe(beam.length);
    for (const { plan } of beam) {
      expect(plan.length).toBeLessThanOrEqual(4);
      plan.reduce((snapshot, action) => addScAction({ snapshot, action }).snapshot, session.snapshot);
    }
  }
});

test("rejects invalid budgets and non-finite weights", () => {
  const view = JSON.stringify(session.recipients.w.observation);
  expect(() => sequencePlans(view, weights, 0)).toThrow();
  expect(() => sequencePlans(view, weights, 1, 513)).toThrow();
  expect(() => sequencePlans(view, new Float64Array())).toThrow();
});
