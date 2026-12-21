// SPEC: _spec/ml-expanded-learning.puml, _spec/ml-webgpu-policy.puml, _spec/ml-blind-trial.puml
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { initializeGame, openGame } from "../../packages/contracts/src/game-session";
import { mulberry32 } from "../../packages/starchess-core/src";
import { FROZEN_MODEL_ID, planMl, TUTORIAL_PLANNING_PROFILE } from "../../packages/starchess-ml/src";
import { loadChallenger } from "../../packages/starchess-ml/src/challenger";
import { trainedArms } from "../../packages/starchess-ml/src/expanded";
import { searchWidth } from "../../packages/starchess-ml/src/policy";
import { rankerForward } from "../../packages/starchess-ml/src/ranker";
import { planWithWebPolicy, resilientWebPolicy, webPolicy } from "../../packages/starchess-ml/src/webgpu";
import { admitTrial } from "../ml/series/admit-trial";
import { expandedCheckpoints, loadExpandedModels } from "../ml/series/expanded-model";
import { snapshotContext } from "../ml/series/panel";
import { convertPolicy, tensorCache } from "../ml/webgpu/tensor";

test("width uses the cutoff after reserving the baseline", () => {
  expect(searchWidth([5, 4, 2, 1.85], false)).toBe(8);
  expect(searchWidth([5, 4, 2, 1.84], false)).toBe(4);
  expect(searchWidth([5, 4, 2, 1], true)).toBe(8);
  expect(searchWidth([5, 4, 2], false)).toBe(4);
});

test("training identities bind the search profile, weights, and WebLLM audit to the same CPU policy", async () => {
  mkdirSync(".cache/ml", { recursive: true });
  const dir = mkdtempSync(".cache/ml/expanded-model-test-");
  const bytes = Buffer.alloc(85184 * 8);
  const hashes: Record<string, string> = {};
  const publish = () => writeFileSync(dir + "/summary.json", JSON.stringify({
    stage: "complete", source: "a".repeat(64), sha256: hashes,
  }));
  try {
    for (const [i, arm] of trainedArms.entries()) {
      bytes.writeDoubleLE(i + 0.25, bytes.length - 8);
      hashes[arm] = createHash("sha256").update(bytes).digest("hex");
      writeFileSync(dir + "/" + arm + ".bin", bytes);
    }
    publish();
    const { policy } = convertPolicy(bytes);
    expect(policy.readFloatLE(policy.length - 4)).toBe(3.25);
    expect(JSON.parse(tensorCache(policy).toString()).records[0].nbytes).toBe(85184 * 4);
    const models = await loadExpandedModels(dir);
    expect(new Set(Object.values(models).map(m => m.modelId)).size).toBe(8);
    const checkpoints = await expandedCheckpoints(dir);
    const model = models.full;
    const load = (data: object) => loadChallenger(JSON.stringify(data), model.modelId);
    expect(await load(checkpoints.full)).toMatchObject({ adaptive: true });
    for (const changed of [checkpoints.combined, checkpoints.human, { ...checkpoints.full, weights: "" },
      { ...checkpoints.full, training: "b".repeat(64) }, { ...checkpoints.full, extra: true }]) {
      await expect(load(changed)).rejects.toThrow();
    }
    const session = openGame(initializeGame()).session;
    const ctx = () => snapshotContext(session, "w", mulberry32(123));
    const plan = await planWithWebPolicy(session.snapshot, ctx(), model, async input =>
      rankerForward(model.policyWeights, input).logits, true);
    expect(plan.rows).toBe(256);
    expect(plan.maxError).toBe(0);
    expect(plan.actions).toEqual(planMl(session.snapshot, ctx(), model, TUTORIAL_PLANNING_PROFILE));
    bytes.writeDoubleLE(NaN);
    writeFileSync(dir + "/human.bin", bytes);
    await expect(loadExpandedModels(dir)).rejects.toThrow("Wrong training tensor");
    hashes.human = createHash("sha256").update(bytes).digest("hex");
    publish();
    await expect(loadExpandedModels(dir)).rejects.toThrow("policy weight");
    expect(() => convertPolicy(bytes)).toThrow();
    expect(() => convertPolicy(bytes.subarray(8))).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("human admission requires the selected challenger, exact hardware reports and a positive independent gate", () => {
  const id = "a".repeat(64);
  const result = { valid: true, strengthPass: true, ids: { frozen: FROZEN_MODEL_ID, challenger: id } };
  const expected = { suite: "starchess.hardware.v1", id, checkpoint: "b".repeat(64), fixtures: "c".repeat(64) };
  const prefixes = ["reference/", "contender/"];
  const measurements = ["frozen", "challenger"].map((arm, i) => ({
    arm, prefix: prefixes[i]!, samples: 24, scored: i ? 2048 : 96, maxError: 0.000001,
    startup: 2000, p50: 40, p95: 65, max: 110, backend: "webllm",
    adapters: [{ isFallbackAdapter: false, architecture: "", vendor: "", description: "" }],
  }));
  const report = { ...expected, measurements };
  const check = () => admitTrial(result, report, expected, prefixes);
  expect(check).not.toThrow();
  for (const field of ["valid", "strengthPass"] as const) {
    expect(() => admitTrial({ ...result, [field]: false }, report, expected, prefixes)).toThrow();
  }
  for (const change of [{ startup: 4000 }, { max: 500 }, { samples: 23 }, { scored: 96 },
    { maxError: 1e-4 }, { prefix: "reference/" }, { backend: "cpu" }, { adapters: [] },
    { adapters: [{ ...measurements[0]!.adapters[0]!, isFallbackAdapter: true }] }]) {
    const modified = [measurements[0]!, { ...measurements[1]!, ...change }];
    expect(() => admitTrial(result, { ...report, measurements: modified }, expected, prefixes)).toThrow();
  }
  expect(() => admitTrial(result, report, { ...expected, fixtures: "different" }, prefixes)).toThrow();
  expect(() => admitTrial(result, report, { ...expected, id: FROZEN_MODEL_ID }, prefixes)).toThrow();
});

test("rejects stale GPU model identity and demotes once after invalid, rejected or late scores", async () => {
  const row = { columns: [0], values: [1] };
  const input = { state: row, actions: [row] };
  const scorer = webPolicy({ embeddings: { async create(request) {
    expect(request.model).toBe("candidate");
    return { model: FROZEN_MODEL_ID, data: [{ index: 0, embedding: [9] }] };
  } } }, "candidate");
  await expect(scorer(input)).rejects.toThrow("response mismatch");
  let release!: (value: number[]) => void;
  const late = new Promise<number[]>(resolve => { release = resolve; });
  const cpu = await resilientWebPolicy(async () => [], () => {}, 50)(input);
  for (const score of [async () => [NaN], async () => [1, 2], async () => { throw Error("lost"); }, async () => late]) {
    let failures = 0;
    const safe = resilientWebPolicy(score, () => { failures++; }, 10);
    expect(await safe(input)).toEqual(cpu);
    expect(await safe(input)).toEqual(cpu);
    expect(failures).toBe(1);
  }
  release([99]);
  expect(() => resilientWebPolicy(scorer, () => {}, 0)).toThrow();
});
