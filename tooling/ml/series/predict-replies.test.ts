// SPEC: _spec/ml-challenger.puml
import { expect, test } from "bun:test";
import { initializeGame, openGame } from "../../../packages/contracts/src/game-session";
import { planKey } from "../../../packages/contracts/src/plan";
import { opponentModel } from "../../../packages/starchess-ml/src/opponent";
import { LIMITS, replyScenarios, select } from "../../../packages/starchess-ml/src/search";
import { PARAMS } from "../../../packages/starchess-ml/src/sequence";
import { TUTORIAL_PLANNING_PROFILE } from "../../../packages/starchess-ml/src/tactics";
import { snapshotContext } from "./panel";
import { gasAttack, promotionTarget } from "./predict-replies";

test("gas rewrites a same-origin promotion to the actual last rank", () => {
  const step = { kind: "stimStep", from: "d6", to: "d7", timing: "B", color: "w" } as const;
  const move = { kind: "classical", from: "d6", to: "d7", timing: "C", color: "w", promotion: "q" } as const;
  expect(promotionTarget([step, move], move)).toBe("d8");
});

test("enemy prediction sees only the inferred parent and preserves the fixed work budget", () => {
  const session = openGame(initializeGame()).session;
  const context = snapshotContext(session, "w", () => 0.5);
  const profile = TUTORIAL_PLANNING_PROFILE;
  const predict = opponentModel(new Float64Array(PARAMS));
  const baseline = replyScenarios(session.snapshot, context, profile);
  const mix = replyScenarios(session.snapshot, context, profile, predict);
  expect(mix.length).toBeGreaterThan(0);
  for (const [i, scenario] of mix.entries()) {
    expect(scenario.replies.length).toBeLessThanOrEqual(LIMITS.enemyPlans);
    expect(planKey(scenario.replies[0]!)).toBe(planKey(baseline[i]!.replies[0]!));
    expect(scenario.replies.flat().every(a => a.color === "b")).toBe(true);
  }
  const changed = { ...session.snapshot, gas: { ...session.snapshot.gas, b: 0 }, ccLives: { ...session.snapshot.ccLives, b: 1 } };
  expect(replyScenarios(changed, { ...context, bank: { ...context.bank, b: 12 } }, profile, predict)).toEqual(mix);
  let calls = 0;
  select(session.snapshot, context, { predict(parent, side, bank) {
    calls++;
    expect(parent.queue?.actions).toEqual([]);
    expect(parent).not.toBe(session.snapshot);
    return predict(parent, side, bank);
  } }, profile);
  expect(calls).toBe(mix.length);
});

test("distinguishes gas and attack from gas and straight promotion", () => {
  const step = { kind: "stimStep", from: "d5", to: "d6", timing: "B", color: "w" } as const;
  const attack = { kind: "classical", from: "d6", to: "e7", timing: "C", color: "w" } as const;
  expect(gasAttack([step, attack])).toBe(true);
  expect(gasAttack([step, { ...attack, to: "d7" }])).toBe(false);
});
