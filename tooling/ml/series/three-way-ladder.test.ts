// SPEC: _spec/ml-three-way-ladder.puml
import { expect, test } from "bun:test";
import { EXPERIMENT_OPENING_VERSION } from "../../../packages/runtime/src/ladder/openings";
import { makeRecord } from "../../../packages/runtime/tests/ladder-fixture";
import { openingManifest, threeWayOpenings, valueCurveOpenings } from "./panel";
import { scheduleThreeWay, verifyThreeWayPairing } from "./three-way-ladder";

test("all three pairings reuse both colors on the same fresh 40 openings", () => {
  const earlier = openingManifest();
  const curve = valueCurveOpenings();
  const previous = new Set([
    ...earlier.training, ...Object.values(earlier.heldOut).flat(),
    ...curve.training, ...curve.heldOut,
  ].map(({ identity }) => identity));
  const { openings } = threeWayOpenings();
  expect(openings).toHaveLength(40);
  expect(openings.every(({ identity }) => !previous.has(identity))).toBe(true);
  const schedule = scheduleThreeWay(openings);
  expect(schedule).toHaveLength(3);
  expect(new Set(schedule.flatMap(({ units }) => units.map(({ unitId }) => unitId))).size).toBe(120);
  for (const { units } of schedule) {
    expect(units.map(({ seed }) => seed.seedIndex)).toEqual(openings.map(({ seedIndex }) => seedIndex));
    expect(units.every(({ seed, games }) => seed.split === "heldOut" && games[0].colourOfA === "w" && games[1].colourOfA === "b")).toBe(true);
  }
}, 60_000);

test("pair accounting rejects incomplete, duplicate, or substituted games", () => {
  const openings = Array.from({ length: 40 }, (_, index) => ({ seedIndex: 4200 + index, identity: String(index) }));
  const { units } = scheduleThreeWay(openings)[0]!;
  const records = units.flatMap((unit) => unit.games.map(({ colourOfA }) => makeRecord({
    a: unit.a,
    b: unit.b,
    unitId: unit.unitId,
    recordId: `${unit.unitId}:${colourOfA}`,
    seedIndex: unit.seed.seedIndex,
    colourOfA,
    openingVersion: EXPERIMENT_OPENING_VERSION,
  })));
  verifyThreeWayPairing(units, [...records].reverse());
  expect(() => verifyThreeWayPairing(units, records.slice(1))).toThrow("Missing or excess games");
  expect(() => verifyThreeWayPairing(units, [records[1]!, ...records.slice(1)])).toThrow("Unexpected or repeated color");
  expect(() => verifyThreeWayPairing(units, [{ ...records[0]!, seedIndex: 9000 }, ...records.slice(1)])).toThrow();
  expect(() => scheduleThreeWay([{ ...openings[0]!, identity: openings[1]!.identity }, ...openings.slice(1)])).toThrow("Duplicate opening position");
});
