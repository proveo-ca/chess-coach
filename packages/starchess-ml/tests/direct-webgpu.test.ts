// SPEC: _spec/ml-direct-policy.puml, _spec/ml-webgpu-policy.puml
import { expect, test } from "bun:test";
import { encodeObservation } from "@chess-coach/contracts";
import { initializeGame, openGame } from "@chess-coach/contracts/game-session";
import { STATE_FEATURES } from "@chess-coach/policy";
import { PARAMS, planDirect } from "../src/direct-policy";
import { directWebPolicy, planDirectWeb, verifyDirectWeb } from "../src/direct-webgpu";
import { HIDDEN, sequenceForward, token, TOKENS } from "../src/sequence";

const model = "direct-test";
const session = openGame(initializeGame()).session;
const view = encodeObservation(session.recipients.w.observation);

test("the startup check rejects stale GPU tensors even with a matching model name", async () => {
  const weights = new Float64Array(PARAMS);
  weights[(TOKENS - 1) * HIDDEN] = 1;
  weights[TOKENS * HIDDEN] = 1;
  await verifyDirectWeb(weights, async rows => sequenceForward(weights, rows).logits);
  await expect(verifyDirectWeb(weights, async rows => rows.map(() => 0))).rejects.toThrow("mismatch");
});

test("each WebLLM request carries at most 256 ordered sparse rows and preserves duplicate tokens", async () => {
  const chunks: number[] = [];
  const inputRows: number[][] = [];
  const score = directWebPolicy({ embeddings: {
    async create(request) {
      expect(request.model).toBe(model);
      chunks.push(request.input.length);
      inputRows.push(...request.input);
      return { model, data: request.input.map((row, index) => ({ index, embedding: [row[2]!] })) };
    },
  } }, model);
  const rows = Array.from({ length: 513 }, (_, i) => ({ action: null, features: [i, TOKENS - 1, i] }));
  expect(await score(rows)).toEqual(rows.map(r => r.features[0]!));
  expect(chunks).toEqual([256, 256, 1]);
  expect(inputRows[256]).toEqual([3, 0, 256, 1065353216, TOKENS - 1, 1065353216, 256, 1065353216]);
});

test("the sign-folded Float32 projection reproduces the CPU plan and audits every prefix", async () => {
  const weights = new Float64Array(PARAMS);
  weights[token("deploy:B") * HIDDEN] = -1;
  weights[token("classical") * HIDDEN + 1] = 0.5;
  weights[TOKENS * HIDDEN] = -1;
  weights[TOKENS * HIDDEN + 1] = 0.75;
  function shader(row: number[]) {
    let score = 0;
    for (let h = 0; h < HIDDEN; h++) {
      const output = weights[TOKENS * HIDDEN + h]!;
      let context = 0;
      for (let i = 0; i < row[0]!; i++) {
        const column = row[2 + 2 * i]!;
        const value = new Float32Array(Int32Array.of(row[3 + 2 * i]!).buffer)[0]!;
        const projected = Math.fround(weights[column * HIDDEN + h]! * Math.sign(output));
        context = Math.fround(context + projected * value);
      }
      score = Math.fround(score + Math.abs(output) * Math.tanh(context));
    }
    return score;
  }
  for (const side of ["w", "b"] as const) {
    const observation = encodeObservation(session.recipients[side].observation);
    const chunks: number[] = [];
    const score = directWebPolicy({ embeddings: {
      async create({ input }) {
        chunks.push(input.length);
        return { model, data: input.map((row, index) => ({ index, embedding: [shader(row)] })) };
      },
    } }, model);
    const gpu = await planDirectWeb(observation, weights, [], score, true);
    expect(gpu.actions).toEqual(planDirect(observation, weights));
    expect(gpu.actions.map(a => a.kind)).toEqual(["deploy", "classical"]);
    expect(gpu.rows).toBe(chunks.reduce((sum, n) => sum + n, 0));
    expect(chunks.length).toBe(3);
    expect(gpu.maxError).toBeLessThan(1e-6);
  }
});

test("the GPU selects each action even during a CPU audit", async () => {
  const weights = new Float64Array(PARAMS);
  let steps = 0;
  const audit = await planDirectWeb(view, weights, undefined, async rows => {
    const { logits } = sequenceForward(weights, rows);
    logits[steps++ === 0 ? 1 : 0] = steps;
    return logits;
  }, true);
  expect(planDirect(view, weights)).toEqual([]);
  expect(audit.actions).toHaveLength(1);
  expect(audit.maxError).toBe(2);
  const fast = await planDirectWeb(view, weights, [], async rows => rows.map(() => 0));
  expect(fast.actions).toEqual([]);
  expect(fast).not.toHaveProperty("maxError");
});

test("bad token rows, wrong model, reordered results and malformed scores fail closed", async () => {
  const row = { action: null, features: [0] };
  const scalar = { index: 0, embedding: [1] };
  const make = (data: typeof scalar[], id = model) => directWebPolicy({ embeddings: {
    async create() { return { model: id, data }; },
  } }, model);
  const score = make([scalar]);
  await expect(score([])).rejects.toThrow();
  for (const features of [[], [-1], [TOKENS], [0.2], [NaN], Array(STATE_FEATURES + 1).fill(0)]) {
    await expect(score([{ ...row, features }])).rejects.toThrow();
  }
  await expect(make([scalar], "wrong")([row])).rejects.toThrow();
  for (const data of [[], [scalar, scalar], [{ ...scalar, index: 1 }], [{ ...scalar, embedding: [1, 2] }],
    [{ ...scalar, embedding: [NaN] }]]) {
    await expect(make(data)([row])).rejects.toThrow();
  }
  const weights = new Float64Array(PARAMS);
  await expect(planDirectWeb(view, weights, [], async () => [])).rejects.toThrow();
  await expect(planDirectWeb(view, weights, [], async rows => rows.map(() => Infinity))).rejects.toThrow();
  await expect(planDirectWeb(view, new Float64Array(), [], score)).rejects.toThrow();
});
