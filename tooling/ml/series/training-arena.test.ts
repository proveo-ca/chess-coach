// SPEC: _spec/ml-architecture-series.puml
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { EXPERIMENT_OPENING_VERSION } from "../../../packages/runtime/src/ladder/openings";
import { schedule } from "../../../packages/runtime/src/ladder/schedule";
import { makeRecord } from "../../../packages/runtime/tests/ladder-fixture";
import { formatScFen, normalizeSnapGas } from "../../../packages/starchess-core/src";
import { loadFrozenModel } from "../../../packages/starchess-ml/src";
import { tutorialOpeningForSeed } from "./panel";
import { runTrainingArena, summarizeTrainingArena } from "./training-arena";

const { units } = schedule(["baseline-frozen", "candidate-trained"], {
  games: 20, seeds: Array.from({ length: 20 }, (_, index) => ({ seedIndex: 34000 + index, split: "heldOut" })),
});
const records = units.flatMap(unit => unit.games.map(({ colourOfA }) => makeRecord({
  a: unit.a, b: unit.b, unitId: unit.unitId, recordId: `${unit.unitId}:${colourOfA}`,
  colourOfA, openingVersion: EXPERIMENT_OPENING_VERSION, seedIndex: unit.seed.seedIndex,
  outcome: { draw: false, winner: colourOfA === "w" ? "b" : "w" },
})));

test("training Arena rates the challenger in both colors and requires complete pairs", () => {
  const result = summarizeTrainingArena(units, records);
  expect(result).toMatchObject({ pairs: 20, wins: 40, losses: 0, draws: 0, decision: "pass" });
  expect(result.ci![0]).toBeGreaterThan(0);
  expect(() => summarizeTrainingArena(units, records.slice(1))).toThrow("Missing or excess games");
  expect(summarizeTrainingArena(units, [{ ...records[0]!, usedFallback: true }, ...records.slice(1)]))
    .toMatchObject({ fallbacks: 1, elo: null, ci: null, decision: "inconclusive" });
});

test("the Arena excludes recorded openings and preserves aborted games without crediting Elo", async () => {
  const root = join(import.meta.dir, "../../../.cache/ml");
  mkdirSync(root, { recursive: true });
  const output = mkdtempSync(join(root, "arena-test-"));
  try {
    const excluded = formatScFen(normalizeSnapGas(tutorialOpeningForSeed(34000).opening.session.snapshot));
    const model = { ...loadFrozenModel(), modelId: "test-crash", propose() { throw new Error("test-crash"); } };
    const progress: number[] = [];
    const result = await runTrainingArena(model, 1, new Set([excluded]), output, count => progress.push(count));
    expect(progress).toEqual([1]);
    expect(result).toMatchObject({ pairs: 1, aborts: 2, elo: null, ci: null, decision: "inconclusive" });
    const manifest = JSON.parse(readFileSync(join(output, "arena-manifest.json"), "utf8"));
    expect(manifest.openings[0].seedIndex).toBeGreaterThan(34000);
    const games = readFileSync(join(output, "arena-games.jsonl"), "utf8").trim().split("\n");
    expect(games.map(line => JSON.parse(line).abort.side)).toEqual(["b", "w"]);
  } finally {
    rmSync(output, { recursive: true });
  }
});
