// SPEC: _spec/ladder-gate.puml
import { expect, test } from "bun:test";
import { makeDecision, makeRecord } from "./ladder-fixture";
import { summarizeDecisions } from "../src/ladder/decisions";
import { agreementGate } from "../src/ladder/gate";
import type { LadderRunnerConfig } from "../src/ladder/runner";
import { runLadderGame } from "../src/ladder/runner";
import type { PairedUnit } from "../src/ladder/schedule";
import { naiveDriver, strategicDriver } from "../src/ladder/strategic-script";

const agreementRecord = (options: {
  exact: number;
  inexact: number;
  split?: "train" | "heldOut";
}) =>
  makeRecord({
    split: options.split ?? "heldOut",
    decisions: [
      ...Array.from({ length: options.exact }, (_, index) =>
        makeDecision({ window: index, side: "b", exactAgreement: true, familyAgreement: true }),
      ),
      ...Array.from({ length: options.inexact }, (_, index) =>
        makeDecision({
          window: options.exact + index,
          side: "b",
          exactAgreement: false,
          familyAgreement: false,
          teacherRank: null,
        }),
      ),
    ],
  });

test("19-of-20 held-out agreement passes a 0.8 agreement gate", () => {
  const records = [agreementRecord({ exact: 19, inexact: 1 })];
  const verdict = agreementGate(records, {
    candidate: "candidate",
    threshold: 0.8,
    minWindows: 10,
    split: "heldOut",
    bootstrap: 100,
  });
  expect(verdict.decision).toBe("pass");
  expect(verdict.exitCode).toBe(0);
  expect(verdict.statistic).toBeCloseTo(0.95, 12);
  expect(verdict.ci[0]).toBeCloseTo(0.95, 12);
});

test("5-of-20 held-out agreement fails a 0.8 agreement gate", () => {
  const records = [agreementRecord({ exact: 5, inexact: 15 })];
  const verdict = agreementGate(records, {
    candidate: "candidate",
    threshold: 0.8,
    minWindows: 10,
    split: "heldOut",
    bootstrap: 100,
  });
  expect(verdict.decision).toBe("fail");
  expect(verdict.exitCode).toBe(1);
  expect(verdict.statistic).toBeCloseTo(0.25, 12);
});

test("agreement on the train split never satisfies a held-out gate", () => {
  const records = [agreementRecord({ exact: 20, inexact: 0, split: "train" })];
  const verdict = agreementGate(records, {
    candidate: "candidate",
    threshold: 0.8,
    minWindows: 10,
    split: "heldOut",
    bootstrap: 100,
  });
  expect(verdict.decision).toBe("inconclusive");
  expect(verdict.reason).toContain("insufficient decision windows");
});

test("summarizeDecisions filters by split and script", () => {
  const records = [
    agreementRecord({ exact: 10, inexact: 0, split: "train" }),
    agreementRecord({ exact: 15, inexact: 5 }),
  ];
  const heldOut = summarizeDecisions(records, { script: "candidate", split: "heldOut" });
  expect(heldOut.windows).toBe(20);
  expect(heldOut.exactAgreementRate).toBeCloseTo(0.75, 12);
  expect(heldOut.coverageWithinDecisions).toBeCloseTo(0.75, 12);
  const train = summarizeDecisions(records, { script: "candidate", split: "train" });
  expect(train.windows).toBe(10);
  expect(train.exactAgreementRate).toBeCloseTo(1, 12);
  const baseline = summarizeDecisions(records, { script: "baseline", split: "all" });
  expect(baseline.windows).toBe(0);
});

test("the runner records shadow-teacher decisions with live coverage", async () => {
  const unit: PairedUnit = {
    unitId: "ladder:u:0:adjutant-naive|adjutant-strategic:s0",
    a: "adjutant-naive",
    b: "adjutant-strategic",
    seed: { seedIndex: 0, split: "heldOut" },
    games: [{ colourOfA: "w" }, { colourOfA: "b" }],
  };
  const config: LadderRunnerConfig = {
    scripts: { "adjutant-naive": naiveDriver, "adjutant-strategic": strategicDriver },
    maxWindows: 2,
    probeTeacherOn: ["adjutant-strategic"],
  };
  const record = await runLadderGame(unit, 0, config);
  expect(record.decisions).toHaveLength(2);
  for (const decision of record.decisions) {
    expect(decision.side).toBe("b");
    expect(decision.teacherKey).not.toBeNull();
    expect(decision.teacherFamily.length).toBeGreaterThan(0);
    expect(decision.observationDigest).toHaveLength(64);
    expect(decision.enumeratedCount).toBeGreaterThanOrEqual(1);
  }
  const summary = summarizeDecisions([record], { script: "adjutant-strategic" });
  expect(summary.windows).toBe(2);
  expect(summary.exactAgreementRate).toBeGreaterThanOrEqual(0);
  expect(summary.exactAgreementRate).toBeLessThanOrEqual(1);
}, 30_000);
