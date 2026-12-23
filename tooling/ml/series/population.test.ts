// SPEC: _spec/ml-challenger.puml
import { expect, test } from "bun:test";
import { causalBoard } from "../../../packages/contracts/tests/causal-fixture";
import { FROZEN_MODEL_ID, loadFrozenModel } from "../../../packages/starchess-ml/src";
import { calibratedValue, CHANNELS, UNITS, VALUE_PARAMS } from "../../../packages/starchess-ml/src/calibrated";
import { opponentModel } from "../../../packages/starchess-ml/src/opponent";
import { PARAMS } from "../../../packages/starchess-ml/src/sequence";
import { tutorialOpeningForSeed } from "./panel";
import { experimentalModels, openings, populationSchedule, populationSeats, positionKey } from "./population";

test("training excludes held-out positions and reserves each newly selected position", () => {
  const [held] = openings(61000, 1, new Set());
  const excluded = new Set([positionKey(tutorialOpeningForSeed(held!.seedIndex))]);
  const training = openings(61000, 2, excluded);
  expect(excluded.size).toBe(3);
  for (const entry of training) {
    expect(entry.identity).not.toBe(held!.identity);
    const opening = tutorialOpeningForSeed(entry.seedIndex);
    expect(entry.identity).toBe(opening.identity);
    expect(excluded.has(positionKey(opening))).toBe(true);
  }
}, 15_000);

test("each opponent faces the student in both colors on exactly the same training openings", () => {
  const seeds = [71001, 71007];
  const units = populationSchedule(seeds);
  expect(populationSeats).toEqual(["frozen", "strategic", "policy", "value", "proxy", "narrow", "self"]);
  expect(units).toEqual(populationSchedule(seeds));
  expect(units).toHaveLength(seeds.length * populationSeats.length);
  expect(new Set(units.map(unit => unit.unitId)).size).toBe(units.length);
  for (const seat of populationSeats) {
    const pairs = units.filter(({ a, b }) => (a === "student" && b === seat) || (b === "student" && a === seat));
    expect(pairs.map(unit => unit.seed)).toEqual(seeds.map(seedIndex => ({ seedIndex, split: "train" })));
    for (const pair of pairs) expect(pair.games).toEqual([{ colourOfA: "w" }, { colourOfA: "b" }]);
  }
  expect(() => populationSchedule([71001, 71007, 71001])).toThrow();
});

test("only policy and self predict replies, only value and self calibrate scores, Frozen remains unchanged", () => {
  const frozen = loadFrozenModel();
  const snapshot = causalBoard([["e1", "k", "w"], ["e8", "k", "b"], ["d2", "p", "b"]], { stored: { w: 12, b: 0 } });
  const bank = snapshot.stored!;
  const baseline = frozen.evaluate(snapshot, bank, "w", 0);
  const sequence = Float64Array.from({ length: PARAMS }, (_, i) => 0.05 * (i % 13 - 6));
  const weights = Array<number>(VALUE_PARAMS).fill(0);
  weights[0] = weights[CHANNELS * UNITS] = 1;
  const { policy, value, self } = experimentalModels(sequence, weights, "a".repeat(64));
  expect(new Set([frozen, policy, value, self].map(model => model.modelId)).size).toBe(4);
  for (const model of [policy, value, self]) expect(model.propose).toBe(frozen.propose);
  const reply = opponentModel(sequence)(snapshot, "b", bank);
  expect(reply.length).toBeGreaterThan(0);
  expect(reply).not.toEqual(opponentModel(new Float64Array(PARAMS))(snapshot, "b", bank));
  expect(policy.predict!(snapshot, "b", bank)).toEqual(reply);
  expect(self.predict!(snapshot, "b", bank)).toEqual(reply);
  expect(value).not.toHaveProperty("predict");
  const calibrated = calibratedValue(weights, frozen.evaluate)(snapshot, bank, "w", 0);
  expect(calibrated).toBeGreaterThan(baseline);
  expect(policy.evaluate(snapshot, bank, "w", 0)).toBe(baseline);
  expect(value.evaluate(snapshot, bank, "w", 0)).toBeCloseTo(calibrated);
  expect(self.evaluate(snapshot, bank, "w", 0)).toBeCloseTo(calibrated);
  expect(loadFrozenModel()).toBe(frozen);
  expect(frozen.modelId).toBe(FROZEN_MODEL_ID);
  expect(frozen).not.toHaveProperty("predict");
  expect(frozen.evaluate(snapshot, bank, "w", 0)).toBe(baseline);
});
