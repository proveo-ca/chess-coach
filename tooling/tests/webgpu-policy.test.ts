// SPEC: _spec/ml-webgpu-policy.puml
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { initializeGame, openGame } from "../../packages/contracts/src/game-session";
import { mulberry32 } from "../../packages/starchess-core/src";
import { loadFrozenModel, planMl, TUTORIAL_PLANNING_PROFILE } from "../../packages/starchess-ml/src";
import frozen from "../../packages/starchess-ml/src/frozen-model.json";
import { decodeFrozenWeights, FROZEN_MODEL_ID } from "../../packages/starchess-ml/src/model";
import { rankerForward } from "../../packages/starchess-ml/src/ranker";
import { encodeBatch, planWithWebPolicy, webPolicy } from "../../packages/starchess-ml/src/webgpu";
import { expandedModel } from "../ml/series/ablation";
import { snapshotContext } from "../ml/series/panel";
import { buildPolicy, exportPolicy } from "../ml/webgpu/export";

const weights = decodeFrozenWeights(frozen);
const batch = {
  state: { columns: [0, 2067], values: [-1, 1] },
  actions: [{ columns: [0, 591], values: [2, -0.5] }],
};

test("policy export preserves each frozen tensor in little-endian Float32 layout", () => {
  const { policy, original, maxError } = exportPolicy();
  expect(original).toBe("3156954bfca1f8f21ba87392c1eea6abcc5110692b46cb80d04d02f8e3eacaf3");
  expect(policy.byteLength).toBe(85184 * 4);
  expect(createHash("sha256").update(policy).digest("hex"))
    .toBe("e94fa48eb7781d4b90740117e92e2f86e4f56c481ef94e9bd706fa889a21e2b6");
  let offset = 0;
  for (const tensor of [weights.stateWeights, weights.actionWeights, weights.output, weights.bias]) {
    for (const value of tensor) {
      if (policy.readFloatLE(offset) !== Math.fround(value)) throw Error("Wrong policy tensor at byte " + offset);
      offset += 4;
    }
  }
  expect(offset).toBe(policy.length);
  expect(maxError).toBeLessThan(3e-8);
});

test("export rejects a modified identity, value network, policy or unrelated WASM", () => {
  expect(() => exportPolicy({ ...frozen, modelId: "other" })).toThrow();
  expect(() => exportPolicy({ ...frozen, valueCoefficients: frozen.valueCoefficients.map(x => x + 1) })).toThrow();
  expect(() => exportPolicy({ ...frozen, policyF64leDeflate: "AA==" })).toThrow();
  mkdirSync(".cache/ml", { recursive: true });
  const dir = mkdtempSync(".cache/ml/policy-test-");
  try {
    writeFileSync(dir + "/policy.wasm", Buffer.from("0061736d01000000", "hex"));
    expect(() => buildPolicy(dir)).toThrow("Invalid StarChess library");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("WebLLM preserves signed Float32 bits and disjoint state and action indices", () => {
  expect(encodeBatch(batch)).toEqual([[2, 2, 0, -1082130432, 2067, 1065353216, 2068, 1073741824, 2659, -1090519040]]);
  for (const state of [
    { columns: [-1], values: [1] }, { columns: [2068], values: [1] }, { columns: [1, 1], values: [1, 2] },
    { columns: [0], values: [Number.NaN] }, { columns: [0], values: [1e200] }, { columns: [0], values: [] },
  ]) expect(() => encodeBatch({ ...batch, state })).toThrow();
  expect(() => encodeBatch({ ...batch, actions: [{ columns: [592], values: [1] }] })).toThrow();
  for (const n of [0, 257]) expect(() => encodeBatch({ ...batch, actions: Array(n).fill(batch.actions[0]) })).toThrow();
});

test("the engine must return one ordered finite scalar per proposal from the expected model", async () => {
  const score = { index: 0, embedding: [1.5] };
  const invoke = (data: typeof score[], model = FROZEN_MODEL_ID) => webPolicy({ embeddings: {
    async create(req) {
      expect(req).toEqual({ model: FROZEN_MODEL_ID, input: encodeBatch(batch) });
      return { model, data };
    },
  } })(batch);
  expect(await invoke([score])).toEqual([1.5]);
  await expect(invoke([score], "wrong")).rejects.toThrow();
  for (const data of [[], [score, score], [{ ...score, index: 1 }], [{ ...score, embedding: [1, 2] }],
    [{ ...score, embedding: [NaN] }]]) await expect(invoke(data)).rejects.toThrow();
});

test("asynchronous proposal ranking reproduces both Arena decisions with the reference scorer", async () => {
  const session = openGame(initializeGame()).session;
  for (const side of ["w", "b"] as const) {
    const context = () => snapshotContext(session, side, mulberry32(183));
    for (const expanded of [false, true]) {
      const model = expanded ? expandedModel() : loadFrozenModel();
      const cpu = planMl(session.snapshot, context(), model, TUTORIAL_PLANNING_PROFILE);
      const plan = await planWithWebPolicy(session.snapshot, context(), model,
        async input => rankerForward(weights, input).logits, true);
      expect(plan.actions).toEqual(cpu);
      expect(plan.rows).toBe(expanded ? 256 : 12);
      expect(plan.maxError).toBe(0);
    }
  }
});
