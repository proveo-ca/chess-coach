// SPEC: _spec/ml-tutorial-curriculum.puml
import { expect, test } from "bun:test";
import { EXPERIMENT_OPENING_VERSION } from "../../../packages/runtime/src/ladder/openings";
import { schedule } from "../../../packages/runtime/src/ladder/schedule";
import { makeRecord } from "../../../packages/runtime/tests/ladder-fixture";
import { FROZEN_MODEL_ID, TUTORIAL_PLANNING_PROFILE } from "../../../packages/starchess-ml/src/index";
import { PROMOTION_OPENING_PANELS, TUTORIAL_OPENING_PANELS } from "./panel";
import { summarizeTutorialLadder, tutorialMatchup } from "./tutorial-ladder";

const profile = "marine-capture";
const { units } = schedule(["frozen-ml", `frozen-ml:${profile}`], {
  games: 6,
  seeds: Array.from({ length: 6 }, (_, index) => ({ seedIndex: index + 12000, split: "heldOut" })),
});
const records = units.flatMap((unit) => unit.games.map(({ colourOfA }) => {
  const record = makeRecord();
  return makeRecord({
    a: unit.a, b: unit.b, unitId: unit.unitId, recordId: `${unit.unitId}:${colourOfA}`,
    seedIndex: unit.seed.seedIndex, colourOfA, openingVersion: EXPERIMENT_OPENING_VERSION,
    outcome: { winner: colourOfA === "b" ? "w" : "b", draw: false },
    provenance: { ...record.provenance, modelId: FROZEN_MODEL_ID },
  });
}));

test("the gate counts color swaps as one resampled opening each", () => {
  const result = summarizeTutorialLadder(units, [...records].reverse(), profile);
  expect(result.eligiblePairs).toBe(6);
  expect(result.counts).toEqual({ wins: 12, draws: 0, losses: 0, aborts: 0, fallbacks: 0, timeouts: 0 });
  expect(result.gate.decision).toBe("pass");
  expect(result.qualified).toBe(true);
  expect(result.pairScoreMean).toBe(1);
  expect(result.pairScoreStandardDeviation).toBe(0);
  expect(result.suggestedFinalPairs).toBe(40);
});

test("a fallback or timeout invalidates the entire opening pair", () => {
  const [first, second, third, ...remaining] = records;
  const result = summarizeTutorialLadder(units, [
    { ...first!, usedFallback: true },
    second!,
    { ...third!, status: "aborted", outcome: null, abort: { reason: "timeout", window: 1, side: "w", code: null } },
    ...remaining,
  ], profile);
  expect(result.eligiblePairs).toBe(4);
  expect(result.counts).toEqual({ wins: 8, draws: 0, losses: 0, aborts: 1, fallbacks: 1, timeouts: 1 });
  expect(result.gate.decision).toBe("inconclusive");
  expect(result.qualified).toBe(false);
  expect(result.suggestedFinalPairs).toBeNull();
});

test("rejects missing colors, duplicate records, substituted openings and model drift", () => {
  expect(() => summarizeTutorialLadder(units, records.slice(1), profile)).toThrow("Missing or excess games");
  expect(() => summarizeTutorialLadder(units, [records[1]!, ...records.slice(1)], profile)).toThrow("Unexpected or repeated color");
  expect(() => summarizeTutorialLadder(units, [{ ...records[0]!, seedIndex: 5000 }, ...records.slice(1)], profile)).toThrow();
  const first = records[0]!;
  expect(() => summarizeTutorialLadder(units, [{ ...first, provenance: { ...first.provenance, modelId: "wrong" } }, ...records.slice(1)], profile)).toThrow("Unexpected model identity");
});

test("promotion profiles add only their selected tactics to the qualified tutorial incumbent", () => {
  const incumbent = { visibleMines: true, marineCapture: true, minePlacement: true } as const;
  expect(tutorialMatchup("combined")).toEqual({
    baseline: "frozen-ml",
    candidate: "frozen-ml:combined",
    plannerOptions: { baseline: null, challenger: incumbent },
  });
  for (const [name, tactics] of [
    ["promotion-shield", { promotionShield: true }],
    ["runner-mines", { runnerMines: true }],
    ["promotion-defense", { promotionShield: true, runnerMines: true }],
  ] as const) {
    expect(tutorialMatchup(name)).toEqual({
      baseline: "frozen-ml:combined",
      candidate: `frozen-ml:${name}`,
      plannerOptions: { baseline: incumbent, challenger: { ...incumbent, ...tactics } },
    });
    expect(() => summarizeTutorialLadder(units, records, name)).toThrow("Unexpected matchup");
  }
});

test("promotion seed bands follow the tutorial bands and give each phase its own range", () => {
  let previousLastSeed: number = TUTORIAL_OPENING_PANELS.final.lastSeed;
  for (const { firstSeed, lastSeed } of Object.values(PROMOTION_OPENING_PANELS)) {
    expect(firstSeed).toBeGreaterThan(previousLastSeed);
    previousLastSeed = lastSeed;
  }
});

test("the browser and Arena profile matches the measured promotion-defense challenger", () => {
  const { plannerOptions } = tutorialMatchup("promotion-defense");
  expect(plannerOptions.challenger).toEqual(TUTORIAL_PLANNING_PROFILE);
  expect(plannerOptions.baseline).not.toEqual(TUTORIAL_PLANNING_PROFILE);
});
