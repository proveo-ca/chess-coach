// SPEC: _spec/ladder-gate.puml
import { expect, test } from "bun:test";
import { abortedRecord, makeRecord, sweepRecords } from "./ladder-fixture";
import { pairDiffCi, rate } from "../src/ladder/rating";

test("a 2-0 sweep with a half-draw prior stays finite at 400·log10(9)", () => {
  const records = sweepRecords({
    baseline: "baseline",
    candidate: "candidate",
    units: 1,
    candidateWinUnits: 1,
  });
  const rating = rate(records, { anchor: "baseline", bootstrap: 10 });
  const candidate = rating.entries.find((entry) => entry.script === "candidate")!;
  const baseline = rating.entries.find((entry) => entry.script === "baseline")!;
  expect(baseline.elo).toBeCloseTo(0, 6);
  expect(candidate.elo).toBeCloseTo(400 * Math.log10(9), 6);
  expect(candidate.games).toBe(2);
  expect(candidate.wins).toBe(2);
  expect(baseline.losses).toBe(2);
});

test("a drawn unit rates both scripts exactly equal with draws worth half", () => {
  const drawn = [
    makeRecord({ outcome: { winner: null, draw: true } }),
    makeRecord({
      outcome: { winner: null, draw: true },
      colourOfA: "b",
      recordId: "ladder:u:0:baseline|candidate:s0:b",
    }),
  ];
  const rating = rate(drawn, { bootstrap: 10 });
  expect(rating.entries[0]!.elo).toBeCloseTo(rating.entries[1]!.elo, 12);
  expect(rating.entries[0]!.draws).toBe(2);
  expect(rating.entries[1]!.draws).toBe(2);
});

test("aborted games are excluded from the fit and reported separately", () => {
  const records = [
    ...sweepRecords({ baseline: "baseline", candidate: "candidate", units: 1, candidateWinUnits: 1 }),
    abortedRecord({
      a: "baseline",
      b: "candidate",
      unitId: "ladder:u:1:baseline|candidate:s1",
      recordId: "ladder:u:1:baseline|candidate:s1:w",
      abort: { side: "w", reason: "admission", window: 2, code: "SC_QUEUE_SHAPE" },
    }),
  ];
  const rating = rate(records, { anchor: "baseline", bootstrap: 10 });
  expect(rating.excluded.abortedGames).toBe(1);
  const candidate = rating.entries.find((entry) => entry.script === "candidate")!;
  const baseline = rating.entries.find((entry) => entry.script === "baseline")!;
  expect(candidate.games).toBe(2);
  expect(candidate.aborted).toBe(1);
  expect(baseline.aborted).toBe(1);
  expect(baseline.abortRate).toBeCloseTo(1 / 3, 12);
});

test("bootstrap confidence intervals are deterministic for identical records", () => {
  const records = sweepRecords({
    baseline: "baseline",
    candidate: "candidate",
    units: 8,
    candidateWinUnits: 5,
  });
  const first = rate(records, { bootstrap: 50 });
  const second = rate(records, { bootstrap: 50 });
  expect(second).toEqual(first);
  const candidate = first.entries.find((entry) => entry.script === "candidate")!;
  expect(candidate.ci[0]).toBeLessThanOrEqual(candidate.ci[1]);
});

test("pairDiffCi counts only units with both colour halves finished", () => {
  const records = sweepRecords({ baseline: "baseline", candidate: "candidate", units: 4, candidateWinUnits: 4 });
  const brokenHalfId = "ladder:u:2:baseline|candidate:s2:b";
  const withoutBrokenHalf = records.filter((record) => record.recordId !== brokenHalfId);
  const broken = abortedRecord({
    a: "baseline",
    b: "candidate",
    unitId: "ladder:u:2:baseline|candidate:s2",
    recordId: brokenHalfId,
    abort: { side: "w", reason: "admission", window: 1, code: "SC_QUEUE_SHAPE" },
  });
  const diff = pairDiffCi([...withoutBrokenHalf, broken], "baseline", "candidate", { bootstrap: 20 });
  expect(diff.finishedUnits).toBe(3);
  expect(diff.eloDiff).toBeGreaterThan(0);
  expect(diff.ci[0]).toBeLessThanOrEqual(diff.ci[1]);
});
