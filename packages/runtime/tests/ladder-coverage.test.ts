// SPEC: _spec/ladder-gate.puml
import { expect, test } from "bun:test";
import {
  seedAttackerMemory,
  seedCcIntelForOpening,
  seedKvsForOpening,
  seedRunnerMemory,
} from "@chess-coach/starchess-core";
import { initializeGame, openGame } from "../../contracts/src/game-session";
import {
  actionKey,
  buildCoverageCorpus,
  coverageProbe,
  familyKey,
  planKey,
  type PlanAction,
} from "../src/ladder/coverage";

test("plan keys are field-order independent (the false-zero trap)", () => {
  const coreLiteral = {
    timing: "C",
    kind: "classical",
    color: "w",
    from: "d2",
    to: "d4",
  } as PlanAction;
  const zodNormalized = {
    kind: "classical",
    timing: "C",
    color: "w",
    from: "d2",
    to: "d4",
  } as PlanAction;
  expect(planKey([coreLiteral])).toBe(planKey([zodNormalized]));
  expect(actionKey(coreLiteral)).toBe(actionKey(zodNormalized));
});

test("self-targeted specials normalize an absent to onto from", () => {
  const coreStyle = {
    timing: "B",
    kind: "spiderMine",
    color: "w",
    from: "d4",
    to: "d4",
  } as PlanAction;
  const zodStyle = { kind: "spiderMine", timing: "B", color: "w", from: "d4" } as PlanAction;
  expect(actionKey(coreStyle)).toBe(actionKey(zodStyle));
  const siegeCore = {
    timing: "B",
    kind: "siegeMode",
    color: "w",
    from: "e5",
    to: "e5",
  } as PlanAction;
  const siegeZod = { kind: "siegeMode", timing: "B", color: "w", from: "e5" } as PlanAction;
  expect(actionKey(siegeCore)).toBe(actionKey(siegeZod));
  // A real destination is never rewritten.
  const jump = { kind: "tacticalJump", timing: "B", color: "w", from: "e1", to: "a8" } as PlanAction;
  expect(actionKey(jump)).toContain('"a8"');
});

test("family keys cover singles, stacks, and the pass plan", () => {
  expect(familyKey([])).toBe("pass");
  expect(familyKey([{ kind: "classical", timing: "C", color: "w", from: "a", to: "b" } as PlanAction])).toBe("classical");
  expect(
    familyKey([
      { kind: "deploy", timing: "B", color: "w", from: "e1", to: "d1", unit: "n" } as PlanAction,
      { kind: "classical", timing: "C", color: "w", from: "d2", to: "d4" } as PlanAction,
    ]),
  ).toBe("deploy:B+classical:C");
});

test("the probe measures the canonical opening against the strategic teacher", async () => {
  const opened = openGame(initializeGame());
  const side = "w" as const;
  const position = {
    snapshot: structuredClone(opened.session.snapshot),
    side,
    observationJson: JSON.stringify(opened.session.recipients[side].observation),
    strategicCtx: {
      color: side,
      storedFor: (color: "w" | "b") => opened.session.bank[color],
      kvs: seedKvsForOpening(opened.session.snapshot).perSide[side],
      ccIntel: seedCcIntelForOpening().perSide[side],
      runnerMemory: seedRunnerMemory().perSide[side],
      attackerMemory: seedAttackerMemory().perSide[side],
    },
  };
  const report = coverageProbe([position]);
  expect(report.version).toBe("chess-coach.ladder-coverage.v1");
  expect(report.enumerationVersion).toBe("chess-coach.enumeration.v1");
  expect(report.positions).toBe(1);
  expect(report.teacherNullWindows).toBe(0);
  expect(report.overall.plans).toBeGreaterThan(0);
  expect(report.overall.exactCoverage).toBeGreaterThanOrEqual(0);
  expect(report.overall.exactCoverage).toBeLessThanOrEqual(1);
  expect(report.perFamily.length).toBeGreaterThan(0);
  expect(report.stacksRollup.total).toBeGreaterThan(0);
  expect(report.enumeration.stopReasons.capacity).toBe(1);
  expect(report.teacherTruncatedWindows).toBe(0);
  // Most-missing families sort first; every row carries example keys.
  for (const row of report.perFamily.slice(0, 3)) {
    expect(row.total).toBeGreaterThanOrEqual(row.exactPresent);
    expect(row.missingExamples.length).toBeLessThanOrEqual(8);
  }
}, 30_000);

test("buildCoverageCorpus harvests real strategic positions and reports them", async () => {
  const { positions, report } = await buildCoverageCorpus({ seeds: [0], units: 1, maxWindows: 2 });
  expect(positions).toHaveLength(4);
  expect(report.positions).toBe(4);
  expect(report.perFamily.length).toBeGreaterThan(0);
  expect(report.teacherTruncatedWindows).toBe(0);
  for (const position of positions) {
    expect(typeof position.observationJson).toBe("string");
    expect(JSON.parse(position.observationJson)).toHaveProperty("cells");
  }
}, 30_000);
