// SPEC: _spec/ml-expanded-learning.puml
import { expect, test } from "bun:test";
import { initializeGame, openGame } from "../../../packages/contracts/src/game-session";
import { planKey } from "../../../packages/contracts/src/plan";
import { loadFrozenModel, TUTORIAL_PLANNING_PROFILE as profile } from "../../../packages/starchess-ml/src";
import frozen from "../../../packages/starchess-ml/src/frozen-model.json";
import { decodeFrozenWeights } from "../../../packages/starchess-ml/src/model";
import { createPolicyProposer, searchWidth } from "../../../packages/starchess-ml/src/policy";
import { expandedPlans } from "../../../packages/starchess-ml/src/proposals";
import { rankerForward } from "../../../packages/starchess-ml/src/ranker";
import { prepareSearch, select } from "../../../packages/starchess-ml/src/search";
import { planWithWebPolicy } from "../../../packages/starchess-ml/src/webgpu";
import { expandedPool, example } from "./expanded-examples";
import { snapshotContext } from "./panel";
import { calibratedWidth, compareWidths, fitCutoff, widthDecision, widthModels } from "./search-width";

test("fit chooses the smallest cutoff keeping 95% of fixed-eight hits on training alone", () => {
  const row = (gap: number, rank: number) => ({ gap, adaptive: 8, narrow: 4, wide: 8, rank });
  const training = [
    ...Array.from({ length: 16 }, () => row(0.9, 2)),
    row(0, 5), row(0.01, 8), row(0.02, 6), row(0.9, 7), row(0.001, Infinity),
  ];
  const cutoff = fitCutoff(training);
  expect(cutoff).toBe(0.02);
  expect(compareWidths(training, cutoff).calibrated).toEqual({
    positions: 21, retained: 19, slots: 100, meanSlots: 100 / 21, distribution: { 4: 17, 8: 4 },
  });
  expect(compareWidths(training, cutoff - 0.00001).calibrated.retained).toBe(18);
  expect(compareWidths([row(0.4, 6)], cutoff).calibrated.retained).toBe(0);
  expect(fitCutoff([row(0, 8), row(0.4, 1)])).toBe(0);
  expect(() => fitCutoff([row(0.1, Infinity)])).toThrow("No retained training targets");
});

test("calibrated search preserves urgent defense and distinguishes gaps hidden by hundredth rounding", () => {
  const width = calibratedWidth(0.001);
  expect(width([5, 4, 3, 2.999], false)).toBe(8);
  expect(width([5, 4, 3, 2.998], false)).toBe(4);
  expect(width([5, 4, 3, 2.998], true)).toBe(8);
  expect(width([5, 4, 3], false)).toBe(4);
  expect(calibratedWidth(0)([5, 4, 3, 3], false)).toBe(8);
  expect(calibratedWidth(0)([5, 4, 3, 2.99999], false)).toBe(4);
  expect(searchWidth([5, 4, 3, 2.998], false)).toBe(8);
  for (const value of [NaN, Infinity, -1]) expect(() => calibratedWidth(value)).toThrow();
});

test("each research model keeps the Strategic plan and binds only its own changed settings", async () => {
  const weights = decodeFrozenWeights(frozen);
  const full = { ...loadFrozenModel(), policyWeights: weights, expanded: true, adaptive: true,
    propose: createPolicyProposer(weights, undefined, { expanded: true, adaptive: true }) };
  let calls = 0;
  const additions: typeof expandedPlans = (...args) => {
    calls++;
    return expandedPlans(...args);
  };
  const models = widthModels(full, 0.001, additions, "a".repeat(64));
  expect(models.adaptive).toBe(full);
  expect(new Set(Object.values(models).map(m => m.modelId)).size).toBe(4);
  const changed = widthModels(full, 0.002, additions, "b".repeat(64));
  expect(changed.calibrated.modelId).not.toBe(models.calibrated.modelId);
  expect(changed.fixed8.modelId).toBe(models.fixed8.modelId);
  expect(changed.learned.modelId).not.toBe(models.learned.modelId);
  const session = openGame(initializeGame()).session;
  const ctx = snapshotContext(session, "w", () => 0.5);
  const { parent, incumbent, proposalPool } = prepareSearch(session.snapshot, ctx, profile);
  const pool = expandedPool(session.snapshot, ctx)!;
  const proposed = models.fixed8.propose(parent, ctx, incumbent, proposalPool);
  expect(proposed).toHaveLength(8);
  expect(proposed[0]).toEqual(incumbent[0]!);
  expect(new Set(proposed.map(planKey)).size).toBe(8);
  const target = pool.plans.map(planKey).indexOf(planKey(proposed[7]!));
  const decision = widthDecision(weights, example(pool, [target]));
  expect(decision.rank).toBe(8);
  const measured = compareWidths([decision], 0.001);
  for (const key of ["adaptive", "fixed8", "calibrated"] as const) {
    const model = models[key];
    const plans = model.propose(parent, ctx, incumbent, proposalPool);
    expect(plans).toEqual(proposed.slice(0, measured[key].slots));
    expect(select(session.snapshot, ctx, model, profile).comparisons).toBe(plans.length - 1);
  }
  expect(calls).toBe(0);
  expect(models.learned.propose(parent, ctx, incumbent, proposalPool)).toEqual(full.propose(parent, ctx, incumbent, proposalPool));
  expect(calls).toBe(1);
  const web = await planWithWebPolicy(session.snapshot, ctx, models.learned, async batch => rankerForward(weights, batch).logits);
  expect(calls).toBe(2);
  expect(web.actions).toEqual(select(session.snapshot, ctx, models.learned, profile).selected);
}, 20000);
