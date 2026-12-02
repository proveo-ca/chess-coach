// SPEC: _spec/ladder-gate.puml
import { expect, test } from "bun:test";
import { abortedRecord, sweepRecords } from "./ladder-fixture";
import { gate } from "../src/ladder/gate";

const gateConfig = (overrides: Record<string, unknown> = {}) => ({
  baseline: "baseline",
  candidate: "candidate",
  kind: "superior" as const,
  marginElo: 40,
  ...overrides,
});

test("a 75% candidate sweep passes a +40 Elo superiority gate", () => {
  const records = sweepRecords({
    baseline: "baseline",
    candidate: "candidate",
    units: 40,
    candidateWinUnits: 30,
  });
  const verdict = gate(records, gateConfig({ bootstrap: 400 }));
  expect(verdict.decision).toBe("pass");
  expect(verdict.exitCode).toBe(0);
  expect(verdict.statistic).toBeGreaterThan(40);
  expect(verdict.ci[0]).toBeGreaterThan(40);
  expect(verdict.finishedUnits).toBe(40);
  expect(verdict.abortRates.candidate).toBe(0);
  expect(verdict.configEcho.configDigest).toHaveLength(64);
});

test("a reversed sweep fails the gate with exit code 1", () => {
  const records = sweepRecords({
    baseline: "baseline",
    candidate: "candidate",
    units: 40,
    candidateWinUnits: 10,
  });
  const verdict = gate(records, gateConfig({ bootstrap: 400 }));
  expect(verdict.decision).toBe("fail");
  expect(verdict.exitCode).toBe(1);
  expect(verdict.ci[1]).toBeLessThanOrEqual(40);
});

test("a coin-flip sweep is inconclusive at the +40 bar", () => {
  const records = sweepRecords({
    baseline: "baseline",
    candidate: "candidate",
    units: 40,
    candidateWinUnits: 20,
  });
  const verdict = gate(records, gateConfig({ bootstrap: 400 }));
  expect(verdict.decision).toBe("inconclusive");
  expect(verdict.exitCode).toBe(2);
});

test("insufficient finished units is inconclusive regardless of the sweep", () => {
  const records = sweepRecords({
    baseline: "baseline",
    candidate: "candidate",
    units: 3,
    candidateWinUnits: 3,
  });
  const verdict = gate(records, gateConfig({ bootstrap: 100 }));
  expect(verdict.decision).toBe("inconclusive");
  expect(verdict.exitCode).toBe(2);
  expect(verdict.reason).toContain("insufficient finished units");
});

test("a candidate abort rate above the ceiling fails even a winning candidate", () => {
  const records = [
    ...sweepRecords({ baseline: "baseline", candidate: "candidate", units: 10, candidateWinUnits: 10 }),
    abortedRecord({
      a: "baseline",
      b: "candidate",
      unitId: "ladder:u:10:baseline|candidate:s2",
      recordId: "ladder:u:10:baseline|candidate:s2:w",
      abort: { side: "b", reason: "timeout", window: 1, code: null },
    }),
    abortedRecord({
      a: "baseline",
      b: "candidate",
      unitId: "ladder:u:10:baseline|candidate:s2",
      recordId: "ladder:u:10:baseline|candidate:s2:b",
      abort: { side: "b", reason: "timeout", window: 1, code: null },
    }),
  ];
  const verdict = gate(
    records,
    gateConfig({ bootstrap: 100, minFinishedUnits: 5, maxCandidateAbortRate: 0.05 }),
  );
  expect(verdict.decision).toBe("fail");
  expect(verdict.exitCode).toBe(1);
  expect(verdict.reason).toContain("abort rate");
});

test("non-inferior gates test the minus-margin bar", () => {
  const records = sweepRecords({
    baseline: "baseline",
    candidate: "candidate",
    units: 40,
    candidateWinUnits: 24,
  });
  const verdict = gate(records, gateConfig({ kind: "non-inferior", marginElo: 40, bootstrap: 400 }));
  expect(verdict.decision).toBe("pass");
  expect(verdict.exitCode).toBe(0);
});

test("config digests are stable and sensitive to predeclared parameters", () => {
  const records: never[] = [];
  const first = gate(records, gateConfig({ minFinishedUnits: 1 }));
  const second = gate(records, gateConfig({ minFinishedUnits: 1 }));
  expect(second.configEcho.configDigest).toBe(first.configEcho.configDigest);
  const changed = gate(records, gateConfig({ minFinishedUnits: 1, marginElo: 41 }));
  expect(changed.configEcho.configDigest).not.toBe(first.configEcho.configDigest);
  expect(first.decision).toBe("inconclusive");
});
