// SPEC: _spec/ml-challenger.puml
import { expect, test } from "bun:test";
import { EXPERIMENT_OPENING_VERSION } from "../../../packages/runtime/src/ladder/openings";
import { digest, makeRecord } from "../../../packages/runtime/tests/ladder-fixture";
import { pairedDelta, qualificationSchedule, summarizeQualification } from "./qualify";

const entries = Array.from({ length: 200 }, (_, i) => ({ seedIndex: i, identity: digest(String(i)) }));
const units = qualificationSchedule(entries);
const records = units.flatMap(unit => unit.games.map(({ colourOfA }) => makeRecord({
  unitId: unit.unitId, recordId: unit.unitId + ":" + colourOfA, a: unit.a, b: unit.b, colourOfA,
  seedIndex: unit.seed.seedIndex, openingVersion: EXPERIMENT_OPENING_VERSION,
  outcome: { winner: "w", draw: false },
})));

test("schedules both colors, matching controls and a separate direct match", () => {
  expect(records.length).toBe(1800);
  expect(records.filter(r => [r.a, r.b].includes("challenger")).length).toBe(1100);
  expect(() => qualificationSchedule([...entries.slice(1), entries[1]!])).toThrow();
  const report = summarizeQualification(entries, records);
  expect(report.valid).toBe(true);
  if (!("comparisons" in report)) throw new Error("Missing comparisons");
  expect(report.strengthPass).toBe(false);
  expect(report.comparisons!.proxy).toMatchObject({ delta: 0, ci: [0, 0], pass: false });
  expect(report.direct!.finishedUnits).toBe(200);
  const wins = records.map(r => ({ ...r, outcome: {
    winner: r.a === "challenger" ? r.colourOfA : r.colourOfA === "w" ? "b" as const : "w" as const, draw: false,
  } }));
  expect(pairedDelta(wins, "proxy")).toMatchObject({ pass: true, delta: 1, ci: [1, 1] });
});

test("incomplete, repeated, aborted and fallback games cannot qualify", () => {
  expect(() => summarizeQualification(entries, records.slice(1))).toThrow();
  expect(() => summarizeQualification(entries, [...records.slice(1), records[1]!])).toThrow();
  const result = summarizeQualification(entries, [
    { ...records[0]!, usedFallback: true },
    { ...records[1]!, status: "aborted", outcome: null, abort: { reason: "timeout", code: null, side: "w", window: 0 } },
    ...records.slice(2),
  ]);
  expect(result).toMatchObject({ games: 1800, aborts: 1, fallbacks: 1, valid: false, strengthPass: false });
  expect(result).not.toHaveProperty("direct");
});
