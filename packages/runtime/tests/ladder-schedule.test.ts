// SPEC: _spec/ladder-runtime.puml
import { expect, test } from "bun:test";
import { schedule } from "../src/ladder/schedule";
import { openingForSeed } from "../src/ladder/openings";

const seeds = (count: number, split: "train" | "heldOut" = "train") =>
  Array.from({ length: count }, (_, seedIndex) => ({ seedIndex, split }));

test("schedule pairs every distinct pair in both colours on one opening", () => {
  const result = schedule(["candidate", "baseline", "naive"], { games: 2, seeds: seeds(4) });
  expect(result.version).toBe("chess-coach.ladder-schedule.v1");
  expect(result.units).toHaveLength(6);
  for (const unit of result.units) {
    expect(unit.a <= unit.b).toBe(true);
    expect(unit.games).toEqual([{ colourOfA: "w" }, { colourOfA: "b" }]);
    expect(unit.games).toHaveLength(2);
    expect(unit.seed.seedIndex).toBeGreaterThanOrEqual(0);
  }
  const pairs = new Set(result.units.map((unit) => `${unit.a}|${unit.b}`));
  expect(pairs).toEqual(new Set(["baseline|candidate", "baseline|naive", "candidate|naive"]));
});

test("schedule unit ids are stable and seed-planned", () => {
  const first = schedule(["a", "b"], { games: 1, seeds: [{ seedIndex: 0, split: "train" }] });
  const second = schedule(["a", "b"], { games: 1, seeds: [{ seedIndex: 0, split: "train" }] });
  expect(first).toEqual(second);
  expect(first.units[0]!.unitId).toBe("ladder:u:0:a|b:s0");
});

test("schedule cycles the seed plan across pair units", () => {
  const plan = [1, 2, 3].map((seedIndex) => ({ seedIndex, split: "train" as const }));
  const result = schedule(["a", "b", "c"], { games: 2, seeds: plan });
  const used = result.units.map((unit) => unit.seed.seedIndex);
  expect(used).toEqual([1, 2, 3, 1, 2, 3]);
});

test("schedule rejects duplicate seed indexes across splits", () => {
  const plan = [
    { seedIndex: 1, split: "train" as const },
    { seedIndex: 1, split: "heldOut" as const },
  ];
  expect(() => schedule(["a", "b"], { games: 1, seeds: plan })).toThrow("SEED_INDEX_OVERLAP");
});

test("schedule rejects more paired units than openings", () => {
  expect(() => schedule(["a", "b"], { games: 2, seeds: seeds(1) })).toThrow("GAMES_EXCEED_SEEDS");
});

test("schedule rejects duplicate scripts and malformed identities", () => {
  expect(() => schedule(["a", "a"], { games: 1, seeds: seeds(1) })).toThrow("SCRIPT_DUPLICATE");
  expect(() => schedule(["a", "a|b"], { games: 1, seeds: seeds(1) })).toThrow("SCRIPT_ID");
});

test("seed 0 is the canonical opening with no prologue", () => {
  const opening = openingForSeed(0);
  expect(opening.prologueWindows).toBe(0);
  expect(opening.prologue).toEqual([]);
  expect(opening.session.phase).toBe("unopened");
  expect(opening.session.snapshot.turn).toBe(0);
});

test("prologue openings are deterministic, non-terminal, and turn-advanced", () => {
  for (const seedIndex of [1, 2, 3, 7, 11]) {
    const first = openingForSeed(seedIndex);
    const second = openingForSeed(seedIndex);
    expect(first.prologueWindows).toBeGreaterThanOrEqual(1);
    expect(first.prologueWindows).toBeLessThanOrEqual(6);
    expect(first.prologue).toHaveLength(first.prologueWindows);
    expect(first.session.phase).toBe("unopened");
    expect(first.session.snapshot.turn).toBe(first.prologueWindows);
    expect(second.prologueWindows).toBe(first.prologueWindows);
    expect(second.session.history).toEqual(first.session.history);
    expect(JSON.stringify(second.session.snapshot)).toBe(JSON.stringify(first.session.snapshot));
  }
});
