// SPEC: _spec/ml-challenger.puml
import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { initializeGame, openGame } from "../../../packages/contracts/src/game-session";
import { sequencePlans } from "../../../packages/starchess-ml/src/sequence";
import { boundedEncoder, encodeDecision, fitSequence, loadSequence, measureSequences, saveSequence } from "./train-sequence";

const observation = JSON.stringify(openGame(initializeGame()).session.recipients.w.observation);
const target = [{ kind: "classical", timing: "C", color: "w", from: "d2", to: "d4" }] as const;
test("learns next action and STOP, retains misses, verifies serialized parameters", async () => {
  const rows = encodeDecision({ observation, target });
  const encode = boundedEncoder(rows.reduce((sum, s) => sum + s.rows.length, 0));
  encode({ observation, target });
  expect(() => encode({ observation, target })).toThrow("budget");
  expect(rows.length).toBe(2);
  expect(rows[1]!.label).toBe(0);
  const missing = { observation, target: [{ ...target[0], color: "b" as const }] };
  expect(encodeDecision(missing)).toEqual([]);
  const { weights, curve } = fitSequence(rows, rows);
  expect(curve.at(-1)!.validation!).toBeLessThan(curve[0]!.validation!);
  const result = measureSequences([{ observation, target }, missing], obs => sequencePlans(obs, weights, 4).map(x => x.plan));
  expect(result.counts.plans).toEqual({ actual: 2, covered: 1, first: 1, top5: 1 });
  mkdirSync(".cache/ml", { recursive: true });
  const dir = mkdtempSync(".cache/ml/sequence-test-");
  try {
    const file = dir + "/trial.json";
    const id = saveSequence(file, weights, "test", "train");
    expect((await loadSequence(file)).id).toBe(id);
    const saved = await Bun.file(file).json();
    saved.params[0]++;
    await Bun.write(file, JSON.stringify(saved));
    await expect(loadSequence(file)).rejects.toThrow("checksum");
  } finally { rmSync(dir, { recursive: true }); }
});
