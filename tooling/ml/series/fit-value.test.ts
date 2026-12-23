// SPEC: _spec/ml-challenger.puml
import { test, expect } from "bun:test";
import { causalBoard } from "../../../packages/contracts/tests/causal-fixture";
import { calibratedValue, channels, valueForward } from "../../../packages/starchess-ml/src/calibrated";
import { examples, fitValue, splitFamilies, validateValue } from "./fit-value";

const games = Array.from({ length: 10 }, (_, seed) => {
  const snapshot = causalBoard([["e1", "k", "w"], ["e8", "k", "b"], ["e5", "p", "w"]], { turn: seed + 3 });
  return { seed, id: String(seed), winner: "w" as const, frames: [{ snapshot, bank: snapshot.stored!, w: [], b: [] }], digest: "" };
});

test("both colors and every variant share a split and repeated openings cannot cross", () => {
  const { training, validation } = splitFamilies([...games, ...games.map(g => ({ ...g, id: g.id + "b" }))]);
  expect(validation.length).toBe(4);
  expect(training.some(g => validation.some(v => v.seed === g.seed))).toBe(false);
  expect(() => splitFamilies([...games, { ...games[0]!, seed: 4 }])).toThrow("Overlapping");
});

test("the conservative refit changes the update size and leaves its parent intact", () => {
  const rows = examples(games);
  const { weights } = fitValue(rows);
  const original = [...weights];
  const prior = fitValue(rows, weights, 6);
  const retrained = fitValue(rows, weights, 6, 0.0005);
  expect(weights).toEqual(original);
  expect(retrained).toEqual(fitValue(rows, weights, 6, 0.0005));
  expect(prior).toEqual(fitValue(rows, weights, 6, 0.003));
  expect(retrained.weights).not.toEqual(prior.weights);
  expect(() => fitValue(rows, weights, 1, NaN)).toThrow();
});

test("WDL reverses without moving draw mass, converges and remains bounded", () => {
  const rows = examples(games);
  const model = fitValue(rows);
  const { snapshot, bank } = games[0]!.frames[0]!;
  const p = valueForward(model.weights, channels(snapshot, bank, "w")).p;
  const inverse = valueForward(model.weights, channels(snapshot, bank, "b")).p;
  expect(p).toEqual(inverse.reverse());
  expect(p.reduce((a, b) => a + b)).toBeCloseTo(1);
  expect(model.losses.at(-1)!).toBeLessThan(model.losses[0]!);
  const initial = validateValue(rows, fitValue(rows, undefined, 0));
  expect(validateValue(rows, model).network!.brier).toBeLessThan(initial.network!.brier);
  expect(calibratedValue(model.weights, () => 99)(snapshot, bank, "w", 0)).toBe(99);
  expect(() => calibratedValue([], () => 0)).toThrow();
});
