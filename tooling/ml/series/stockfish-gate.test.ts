// SPEC: _spec/ml-stockfish-gate.puml
import { expect, test } from "bun:test";
import { LadderTimeoutError } from "../../../packages/runtime/src/ladder/drivers";
import { countExposedPairs, withPlanningDeadline } from "./stockfish-gate";

test("both seats get the same absolute planning budget", async () => {
  for (const side of ["w", "b"] as const) {
    let clock = 125;
    const output = await withPlanningDeadline(side, 150, (deadline) => {
      expect(deadline).toBe(275);
      clock = 275;
      return { actions: [] };
    }, { now: () => clock });
    expect(output).toEqual({ actions: [] });
  }
});

test("late synchronous and pending asynchronous plans both time out", async () => {
  let clock = 125;
  let stops = 0;
  const onTimeout = () => { stops++; };
  await expect(withPlanningDeadline("w", 150, () => {
    clock = 276;
    return { actions: [] };
  }, { now: () => clock, onTimeout })).rejects.toMatchObject({ name: "LadderTimeoutError", side: "w" });
  await expect(withPlanningDeadline("b", 10, () => new Promise(() => {}), { onTimeout }))
    .rejects.toBeInstanceOf(LadderTimeoutError);
  expect(stops).toBe(2);
});

test("real Stockfish exposure counts each opening pair once across its colors", () => {
  const game = (unitId: string, distinctScoringWindows: number) => ({
    record: { unitId }, stats: { distinctScoringWindows },
  });
  expect(countExposedPairs([game("a", 2), game("a", 5), game("b", 0), game("b", 1), game("c", 0)])).toBe(2);
});
