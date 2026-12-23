// SPEC: _spec/ml-direct-policy.puml
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { beginScTurn, parseScFen } from "../../../../packages/starchess-core/src/index";
import { observeMlParent } from "../../../../packages/starchess-ml/src/context";
import { planDirect } from "../../../../packages/starchess-ml/src/direct-policy";

const id = process.env.STARC_DIRECT_ID ?? "";
const gpu = process.env.STARC_WEBGPU === "1";
test.skip(!/^[a-f0-9]{64}$/.test(id), "Requires the isolated direct Vite server");

test("the ML worker reproduces the direct checkpoint for both colors", async ({ page }) => {
  const checkpoint = JSON.parse(readFileSync(resolve(__dirname, "../../../../.cache/ml/direct-" + id + "/checkpoint.json"), "utf8"));
  const weights = Float64Array.from(checkpoint.params);
  const requests = ["SCFEN|4k3/8/8/8/8/8/2PPP3/4K3|24|33|P|G:33:33|B:6:6|Q:w:;b:",
    "SCFEN|3nk3/3pppP1/8/2ppppb1/8/4P3/2PP1K2/8|6|33|P|G:11:11|B:5:2|Q:w:;b:"].flatMap(scfen => {
    const opening = parseScFen(scfen);
    const snapshot = beginScTurn(opening).next;
    return (["w", "b"] as const).map(side => ({
      snapshot, context: { side, bank: opening.stored! }, seed: 4, history: { opening, turns: [] },
    }));
  });
  await page.goto("./");
  const results = await page.evaluate(async requests => {
    const worker = new Worker("/starchess/src/ml/opponent.worker.ts?worker_file&type=module", { type: "module" });
    const receive = () => new Promise<{
      kind: string; actions: unknown; modelId: string; backend: string; maxError?: number; rows?: number;
    }>((resolve, reject) => {
      worker.onmessage = event => resolve(event.data);
      worker.onerror = event => reject(new Error(event.message));
    });
    const results = [];
    try {
      if ((await receive()).kind !== "ready") throw Error("Direct worker unavailable");
      for (const [requestId, request] of requests.entries()) {
        const start = performance.now();
        worker.postMessage({ requestId, ...request, audit: true });
        results.push({ ...await receive(), elapsed: performance.now() - start });
      }
      return results;
    } finally { worker.terminate(); }
  }, requests);
  for (const [i, { snapshot, context }] of requests.entries()) {
    const expected = planDirect(observeMlParent(snapshot, context), weights);
    const result = results[i]!;
    expect(result).toMatchObject({ kind: "plan", modelId: id, backend: gpu ? "webllm" : "cpu" });
    expect(result.actions).toEqual(expected);
    expect(result.elapsed).toBeLessThan(500);
    if (gpu) {
      expect(result.rows).toBeGreaterThan(0);
      expect(result.maxError).toBeLessThan(1e-4);
    }
  }
});

test("an early End waits for the model and plays without Strategic or a trial", async ({ page }) => {
  let resume!: () => void;
  const waiting = new Promise<void>(resolve => { resume = resolve; });
  await page.route("**/__direct/checkpoint.json", async route => {
    await waiting;
    await route.continue();
  });
  await page.goto("single?team=w&opponent=ml");
  const layout = page.getByTestId("starchess-play-layout");
  await page.getByTestId("turn-end").click();
  await expect(layout).not.toHaveAttribute("data-opponent-plan", "strategic");
  resume();
  await expect(layout).toHaveAttribute("data-opponent-plan", "ml", { timeout: 10000 });
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("starchess_match_session") ?? "{}")
    .opponentPlanCounts)).toEqual({ ml: 1, strategic: 0 });
  await expect(layout).toHaveAttribute("data-opponent-ready", "true", { timeout: 10000 });
  await page.reload();
  await expect(layout).toHaveAttribute("data-opponent-ready", "true", { timeout: 10000 });
  await page.getByTestId("turn-end").click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("starchess_match_session") ?? "{}")
    .opponentPlanCounts)).toEqual({ ml: 2, strategic: 0 });
  expect(await page.evaluate(() => Object.keys(localStorage).some(k => k.startsWith("starchess_ml_trial")))).toBe(false);
});
