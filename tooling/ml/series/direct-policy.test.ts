// SPEC: _spec/ml-direct-policy.puml
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { EXPERIMENT_OPENING_VERSION } from "../../../packages/runtime/src/ladder/openings";
import { makeRecord } from "../../../packages/runtime/tests/ladder-fixture";
import { HIDDEN, PARAMS, TOKENS, sequenceForward } from "../../../packages/starchess-ml/src/sequence";
import { directTensor, loadDirect, stageDirect } from "../webgpu/direct";
import { confirmationStart, directSchedule, rateDirect } from "./direct-policy";

const id = "b".repeat(64);
const seeds = Array.from({ length: 20 }, (_, i) => 145000 + i);
test("confirmation selects a reproducible opening band per checkpoint", () => {
  expect(confirmationStart(id)).toEqual(confirmationStart(id));
  expect(confirmationStart(id)).not.toEqual(confirmationStart("a".repeat(64)));
  expect(() => confirmationStart("wrong")).toThrow();
});
function fixtures(starts: number[], hybridWins = 0) {
  return directSchedule(starts).flatMap(unit => unit.games.map(({ colourOfA }) => {
    const wins = unit.b !== "hybrid" || starts.indexOf(unit.seed.seedIndex) >= hybridWins;
    const winner = wins === (unit.a === "direct") ? colourOfA : colourOfA === "w" ? "b" : "w";
    return makeRecord({ a: unit.a, b: unit.b, seedIndex: unit.seed.seedIndex, colourOfA,
      unitId: unit.unitId, recordId: unit.unitId + ":" + colourOfA, openingVersion: EXPERIMENT_OPENING_VERSION,
      provenance: { ...makeRecord().provenance, modelId: id }, outcome: { draw: false, winner } });
  }));
}

test("both opponents need positive lower Elo bounds and 20 or more complete pairs each", () => {
  const pass = rateDirect(id, seeds, fixtures(seeds));
  expect(pass.strengthPass).toBe(true);
  expect(pass.comparisons.map(c => c.wins)).toEqual([40, 40]);
  expect(rateDirect(id, seeds, fixtures(seeds, 20)).strengthPass).toBe(false);
  const uncertain = rateDirect(id, seeds, fixtures(seeds, 9));
  expect(uncertain.comparisons[1]!.verdict?.decision).toBe("inconclusive");
  expect(uncertain.strengthPass).toBe(false);
  expect(rateDirect(id, seeds.slice(1), fixtures(seeds.slice(1))).strengthPass).toBe(false);
});

test("a failed game, fallback, repeated color or substituted model cannot qualify", () => {
  const games = fixtures(seeds);
  expect(rateDirect(id, seeds, [{ ...games[0]!, usedFallback: true }, ...games.slice(1)]).strengthPass).toBe(false);
  expect(rateDirect(id, seeds, [{ ...games[0]!, status: "aborted", outcome: null }, ...games.slice(1)]).valid).toBe(false);
  expect(() => rateDirect(id, seeds, [games[1]!, ...games.slice(1)])).toThrow("color");
  expect(() => rateDirect("c".repeat(64), seeds, games)).toThrow("Mixed direct checkpoints");
});

test("the private checkpoint binds the WebLLM tensor to the CPU weights", () => {
  const params = Array.from({ length: PARAMS }, (_, i) => (i % 17 - 8) / 16);
  const payload = { version: "starchess.direct-policy.v1", source: id, params };
  const pin = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  const text = JSON.stringify({ ...payload, id: pin });
  mkdirSync(".cache/ml", { recursive: true });
  const root = mkdtempSync(".cache/ml/direct-test-");
  try {
    stageDirect(root, text, pin);
    const model = loadDirect(root, pin);
    expect(model.checkpoint).toBe(text);
    expect(() => loadDirect(root, "../")).toThrow();
    expect(() => directTensor(text.replace(id, "1".repeat(64)), pin)).toThrow("mismatch");
    expect(() => directTensor(JSON.stringify({ ...payload, id: pin, params: [0] }), pin)).toThrow();
    const features = [7, 13, 7, TOKENS - 1];
    const { logits } = sequenceForward(Float64Array.from(params), [{ action: null, features }]);
    const at = (f: number, h: number) => model.policy.readFloatLE(4 * (f * 32 + h));
    expect(model.policy.length).toBe(85184 * 4);
    let score = 0;
    for (let h = 0; h < 32; ++h) {
      const state = features.reduce((total, f) => total + at(f, h), 0);
      if (h >= HIDDEN) expect(state).toBe(0);
      score += Math.max(0, at(2661, h)) * (at(2660, h) + Math.tanh(state));
    }
    expect(score).toBeCloseTo(logits[0]!, 6);
  } finally { rmSync(root, { recursive: true }); }
});
