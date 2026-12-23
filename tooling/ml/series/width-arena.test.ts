// SPEC: _spec/ml-expanded-learning.puml
import { expect, test } from "bun:test";
import { EXPERIMENT_OPENING_VERSION } from "../../../packages/runtime/src/ladder/openings";
import { makeRecord } from "../../../packages/runtime/tests/ladder-fixture";
import { digest } from "./fit-value";
import { verifyWidthFit, widthSchedule, widthSummary } from "./width-arena";

const entries = Array.from({ length: 24 }, (_, i) => ({ seedIndex: i, identity: digest(i) }));
const ids = { frozen: digest(0), adaptive: digest(1), fixed8: digest(2), calibrated: digest(3), learned: digest(4) };
const units = widthSchedule(entries);
const games = units.flatMap(({ unitId, a, b, games, seed }) => games.map(({ colourOfA }) => {
  const id = (a === "frozen" ? b : a) as keyof typeof ids;
  return makeRecord({
    unitId, recordId: unitId + ":" + colourOfA, a, b, colourOfA, openingVersion: EXPERIMENT_OPENING_VERSION,
    seedIndex: seed.seedIndex, windows: 1, provenance: { ...makeRecord().provenance, modelId: ids[id] },
    outcome: { winner: id === "learned" ? (colourOfA === "b" ? "w" : "b") : "w", draw: false },
  });
}));
const samples = (["adaptive", "fixed8", "calibrated", "learned"] as const)
  .flatMap(id => Array.from({ length: 48 }, () => ({ id, slots: id === "calibrated" ? 4 : 8, ms: 2 })));

test("the completed calibration report pins the training cutoff independently of held-out metrics", () => {
  const fit = { cutoff: 0, modelId: ids.adaptive };
  const report = { ...fit, validation: { positions: 104 } };
  expect(() => verifyWidthFit(fit, report)).not.toThrow();
  expect(() => verifyWidthFit({ ...fit, cutoff: 0.01 }, report)).toThrow("Width fit changed");
  expect(() => verifyWidthFit(fit, fit)).toThrow();
});

test("four diagnostics use the same Frozen starts in both colors with a paired adaptive baseline", () => {
  expect(games).toHaveLength(192);
  const summary = widthSummary(entries, ids, games, samples);
  expect(summary.diagnosticOnly).toBe(true);
  expect(summary.comparisons[1]).toMatchObject({ id: "fixed8", delta: 0, ci: [0, 0], meanSlots: 8 });
  expect(summary.comparisons[2]).toMatchObject({ id: "calibrated", meanSlots: 4, eightSlots: 0 });
  expect(summary.comparisons[3]).toMatchObject({ id: "learned", wins: 48, delta: 0.5, ci: [0.5, 0.5] });
});

test("repeated starts, incomplete games, switched models and missing telemetry invalidate diagnostics", () => {
  expect(() => widthSchedule([...entries.slice(1), entries[1]!])).toThrow();
  expect(() => widthSummary(entries, ids, games.slice(1), samples)).toThrow();
  expect(() => widthSummary(entries, { ...ids, calibrated: digest("other") }, games, samples)).toThrow();
  expect(() => widthSummary(entries, ids, [{ ...games[0]!, usedFallback: true }, ...games.slice(1)], samples)).toThrow();
  expect(() => widthSummary(entries, ids, games, samples.slice(1))).toThrow("Incomplete proposal telemetry");
});
