// SPEC: _spec/ml-challenger.puml
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { EXPERIMENT_OPENING_VERSION } from "../../../packages/runtime/src/ladder/openings";
import { digest, makeRecord } from "../../../packages/runtime/tests/ladder-fixture";
import { loadChallenger } from "../../../packages/starchess-ml/src/challenger";
import { PARAMS } from "../../../packages/starchess-ml/src/sequence";
import { VALUE_PARAMS, VALUE_VERSION } from "../../../packages/starchess-ml/src/calibrated";
import { ablationModels, screeningSchedule, summarizeScreening, variants } from "./ablation";
import { prepareTrial } from "./browser-trial";
import { digest as hash } from "./fit-value";
import { read, write } from "./population";
import { loadSequence, saveSequence } from "./train-sequence";

const entries = Array.from({ length: 24 }, (_, seedIndex) => ({ seedIndex, identity: digest(String(seedIndex)) }));
const units = screeningSchedule(entries);
const rows = units.flatMap(({ a, b, unitId, seed, games }) => games.map(({ colourOfA }) =>
  makeRecord({ a, b, unitId, colourOfA, recordId: unitId + ":" + colourOfA, seedIndex: seed.seedIndex,
    openingVersion: EXPERIMENT_OPENING_VERSION })));

test("the development screen changes one component at a time and never uses a full human refit", () => {
  const trial = { id: digest("sequence"), source: digest("history"), split: "train", weights: new Float64Array(PARAMS) };
  const checkpoint = { id: digest("value"), weights: Array<number>(VALUE_PARAMS).fill(0) };
  const refit = { id: digest("updated"), weights: Array<number>(VALUE_PARAMS).fill(1) };
  const models = ablationModels(trial, checkpoint, refit);
  expect(new Set(Object.values(models).map(m => m.modelId)).size).toBe(variants.length + 1);
  for (const variant of variants) {
    const model = models[variant];
    expect("predict" in model).toBe(["reply", "combined", "refit-combined"].includes(variant));
    expect(model.propose === models.frozen.propose).toBe(variant !== "expanded");
    expect(model.evaluate === models.frozen.evaluate).toBe(["reply", "expanded"].includes(variant));
  }
  expect(() => ablationModels({ ...trial, split: "full" }, checkpoint, refit)).toThrow();
});

test("all arms face Frozen on identical starts and both sides, with deterministic ties", () => {
  expect(rows.length).toBe(288);
  for (const id of variants) {
    const matchup = units.filter(u => [u.a, u.b].includes(id));
    expect(matchup.map(u => u.seed.seedIndex)).toEqual(entries.map(e => e.seedIndex));
    for (const unit of matchup) expect(unit.games.map(g => g.colourOfA)).toEqual(["w", "b"]);
  }
  expect(() => screeningSchedule([...entries.slice(1), entries[1]!])).toThrow();
  const tied = summarizeScreening(entries, rows);
  expect(tied.selected).toBe(variants[0]);
  expect(tied.diagnosticOnly).toBe(true);
  for (const result of tied.comparisons) {
    expect(result).toMatchObject({ wins: 24, draws: 0, losses: 24, finishedUnits: 24, points: 24 });
  }
  const advantage = rows.map(r => r.b === "value" && r.colourOfA === "w" && r.seedIndex === 0
    ? { ...r, outcome: { winner: null, draw: true } } : r);
  const result = summarizeScreening(entries, advantage);
  expect(result.selected).toBe("value");
  expect(result.comparisons.find(x => x.id === "value")?.points).toBe(24.5);
}, 15_000);

test("a missing half, duplicate, abort or fallback invalidates all development comparisons", () => {
  expect(() => summarizeScreening(entries, rows.slice(1))).toThrow();
  expect(() => summarizeScreening(entries, [...rows.slice(1), rows[1]!])).toThrow();
  expect(() => summarizeScreening(entries, [{ ...rows[0]!, usedFallback: true }, ...rows.slice(1)])).toThrow();
  expect(() => summarizeScreening(entries, [{ ...rows[0]!, status: "aborted", outcome: null }, ...rows.slice(1)])).toThrow();
});

test("browser checkpoints identify each Arena arm and expanded proposals transfer no human parameters", async () => {
  mkdirSync(".cache/ml", { recursive: true });
  const dir = mkdtempSync(".cache/ml/arm-fixture-");
  try {
    const seq = dir + "/trial.json", value = dir + "/value.json", manifest = dir + "/manifest.json";
    const trial = saveSequence(seq, new Float64Array(PARAMS), digest("history"), "train");
    const makeValue = (fill: number) => {
      const weights = Array<number>(VALUE_PARAMS).fill(fill);
      return { id: hash([VALUE_VERSION, weights]), weights };
    };
    const base = makeValue(0), updated = makeValue(1);
    const models = ablationModels(await loadSequence(seq), base, updated);
    const sequence = JSON.parse(await read(seq));
    for (const variant of variants) {
      const snapshot = variant.startsWith("refit-") ? updated : base;
      const parameters = variant === "expanded" ? { variant } : { variant, sequence, value: snapshot.weights };
      const expected = models[variant].modelId;
      const candidate = await loadChallenger(JSON.stringify(parameters), expected);
      expect(candidate.modelId).toBe(expected);
      await expect(loadChallenger(JSON.stringify(parameters), models.frozen.modelId)).rejects.toThrow();
    }
    write(value, base);
    const ids = { challenger: models.expanded.modelId, frozen: models.frozen.modelId, trial, value: base.id };
    write(manifest, { ids, selection: "expanded" });
    const result = await prepareTrial(seq, value, manifest);
    expect(result.checkpoint).toEqual({ variant: "expanded" });
    expect(result.fixtures).toHaveLength(8);
    write(dir + "/wrong.json", { ids, selection: "combined" });
    await expect(prepareTrial(seq, value, dir + "/wrong.json")).rejects.toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);
