// SPEC: _spec/ml-value-curve.puml
import { expect, test } from "bun:test";
import { pairedScaleContrast } from "./value-curve";

test("the scaling contrast pairs results by opening identity and resamples complete pairs", () => {
  const small = [
    { seedIndex: 7, score: 0.75 },
    { seedIndex: 2, score: 0.25 },
    { seedIndex: 3, score: 0.5 },
  ];
  const large = [
    { seedIndex: 3, score: 0.5 },
    { seedIndex: 2, score: 1 },
    { seedIndex: 8, score: 0 },
  ];
  const expected = { completeSharedPairs: 2, scoreDelta: 0.375, ci: [0, 0.75] as const };
  expect(pairedScaleContrast(small, large)).toEqual(expected);
  expect(pairedScaleContrast([...small].reverse(), [...large].reverse())).toEqual(expected);
  expect(pairedScaleContrast(small, [large[2]!])).toEqual({
    completeSharedPairs: 0,
    scoreDelta: null,
    ci: null,
  });
  expect(() => pairedScaleContrast(small, [large[0]!, large[0]!])).toThrow();
});
