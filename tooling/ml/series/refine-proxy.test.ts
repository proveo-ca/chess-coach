// SPEC: _spec/ml-challenger.puml
import { test, expect } from "bun:test";
import { planKey } from "../../../packages/contracts/src/plan";
import { candidateFixture } from "../../../packages/policy/tests/candidate-fixture";
import { fitSequence, encodeDecision } from "./train-sequence";
import { safeProxyPlan } from "../../../packages/starchess-ml/src/opponent";
import { proxyChoices, sequenceDriver } from "./refine-proxy";

test("recipient-only plans can mine before a hop without gambling on a clear landing square", () => {
  const move = { kind: "classical", timing: "C", color: "w", from: "e6", to: "d4" } as const;
  const mine = { kind: "spiderMine", timing: "F", color: "w", from: "e6" } as const;
  expect(safeProxyPlan([move, mine])).toBe(false);
  expect(safeProxyPlan([{ ...mine, timing: "B" }, move])).toBe(true);
  expect(safeProxyPlan([move, { ...mine, from: "f3" }])).toBe(true);
});

test("proxy replans at a blocked promotion lane and never uses the other seat's observation", () => {
  const observation = JSON.stringify(candidateFixture("4k3/8/3P4/8/8/8/8/4K3"));
  const blocked = JSON.stringify(candidateFixture("4k3/3p4/3P4/8/8/8/8/4K3"));
  const target = [{ kind: "stimStep", timing: "B", from: "d6", to: "d7", color: "w" },
    { kind: "classical", timing: "C", from: "d7", to: "d8", color: "w", promotion: "q" }] as const;
  const { weights } = fitSequence(encodeDecision({ observation, target }), []);
  const choices = proxyChoices(observation, weights, true);
  expect(planKey(choices[0]!)).toBe(planKey(target));
  expect(choices.length).toBeLessThanOrEqual(256);
  expect(new Set(choices.map(planKey)).size).toBe(choices.length);
  expect(planKey(proxyChoices(blocked, weights)[0]!)).not.toBe(planKey(target));
  expect(proxyChoices(observation, weights)[0]).toEqual(choices[0]);
  const driver = sequenceDriver(weights);
  if (driver.kind !== "recipient") throw Error();
  expect(() => driver.plan({ observationJson: observation, side: "b", rng: Math.random,
    budgetMs: 500, clockNs: process.hrtime.bigint })).toThrow();
});
