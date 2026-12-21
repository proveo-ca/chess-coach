// SPEC: _spec/ml-blind-trial.puml
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

const id = process.env.STARC_TRIAL_ID ?? "";
const key = "starchess_ml_trial_diagnostic_v1";
test.skip(!/^[a-f0-9]{64}$/.test(id), "Requires the isolated trial-qa Vite server");

test("both CPU workers reproduce Arena fixtures within the planning budget", async ({ page }) => {
  const path = resolve(__dirname, "../../../../.cache/ml/browser-" + id + "/fixtures.json");
  const fixtures = JSON.parse(readFileSync(path, "utf8"));
  await page.goto("./");
  for (const arm of ["frozen", "challenger"] as const) {
    const result = await page.evaluate(async ({ fixtures, name }) => {
      const worker = new Worker("/starchess/src/ml/opponent.worker.ts?worker_file&type=module", { type: "module", name });
      const receive = () => new Promise<{ kind: string; actions: unknown; modelId: string }>((resolve, reject) => {
        worker.onmessage = event => resolve(event.data);
        worker.onerror = event => reject(new Error(event.message));
      });
      const rows = [];
      try {
        if ((await receive()).kind !== "ready") throw new Error("Worker unavailable");
        for (const [requestId, { snapshot, seed, context }] of fixtures.entries()) {
          const start = performance.now();
          worker.postMessage({ requestId, snapshot, seed, context });
          const response = await receive();
          rows.push({ ...response, elapsed: performance.now() - start });
        }
        return rows;
      } finally { worker.terminate(); }
    }, { fixtures, name: arm === "challenger" ? id : "reference" });
    expect(result.length).toBe(8);
    for (const [i, row] of result.entries()) {
      expect(row.kind).toBe("plan");
      expect(row.actions).toEqual(fixtures[i][arm]);
      expect(row.modelId === id).toBe(arm === "challenger");
      expect(row.elapsed).toBeLessThan(500);
    }
    console.log(arm, "max planning ms", Math.max(...result.map(x => x.elapsed)));
  }
});

test("Single Player keeps its assignment through resume without revealing scores or weights", async ({ page }) => {
  await page.goto("single?team=w&opponent=ml&map=eclipse");
  const layout = page.getByTestId("starchess-play-layout");
  const ledger = () => page.evaluate(k => JSON.parse(localStorage.getItem(k) ?? "null"), key);
  for (let turn = 0; turn < 2; turn++) {
    await expect(layout).toHaveAttribute("data-opponent-ready", "true", { timeout: 12000 });
    await expect(page.getByTestId("evaluation-score")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /position evaluation/i })).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText(id);
    await expect(page.locator("body")).not.toContainText(/A\/B test fixtures|Blind CPU trial|Trial opponent|Current Frozen|Challenger/);
    await page.getByTestId("turn-end").click();
    await expect.poll(async () => (await ledger())?.games?.[0]?.turns?.length).toBe(turn + 1);
    await expect.poll(() => page.evaluate(() =>
      JSON.parse(localStorage.getItem("starchess_match_session") ?? "null")?.opponentPlanCounts.ml)).toBe(turn + 1);
    if (!turn) {
      await expect(layout).toHaveAttribute("data-opponent-ready", "true", { timeout: 12000 });
      await page.reload();
    }
  }
  const data = await ledger();
  expect(data.games).toHaveLength(1);
  const game = data.games[0];
  expect(game.turns).toEqual([game.modelId, game.modelId]);
  expect(game.result).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem("starchess_ml_trial_v1"))).toBeNull();
  await page.goto("review?color=w&page=1");
  await expect(page.getByText("A/B test fixtures · 0 of 100 completed")).toBeVisible();
});

test("Review reveals arm results and the assigned replay only at 100 diagnostic completions", async ({ page }) => {
  test.setTimeout(180_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("single?team=w&opponent=ml&map=eclipse");
  const layout = page.getByTestId("starchess-play-layout");
  await expect(layout).toHaveAttribute("data-opponent-ready", "true", { timeout: 12000 });
  await page.evaluate(k => {
    const ledger = JSON.parse(localStorage.getItem(k)!);
    if (!ledger?.diagnostic) throw new Error("Requires QA storage");
    ledger.games = ledger.schedule.slice(0, 99).map((arm: number, n: number) => {
      const modelId = arm ? ledger.challengerId : ledger.frozenId;
      return { matchId: "fixture-" + n, modelId, turns: [modelId], result: "draw" };
    });
    ledger.generation = 99;
    localStorage.setItem(k, JSON.stringify(ledger));
    localStorage.removeItem("starchess_match_session");
  }, key);
  await page.goto("review?color=w&page=1");
  await expect(page.getByText("A/B test fixtures · 99 of 100 completed")).toBeVisible();
  await expect(page.getByRole("region", { name: "CPU trial results" })).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(/Trial opponent|Current Frozen|Challenger/);

  await page.goto("single?team=w&opponent=ml&map=eclipse");
  const active = () => page.evaluate(k => JSON.parse(localStorage.getItem(k)!).games[99], key);
  await expect(layout).toHaveAttribute("data-opponent-ready", "true", { timeout: 12000 });
  await expect(page.locator("body")).not.toContainText(/A\/B test fixtures|Blind CPU trial|Trial opponent|Current Frozen|Challenger/);
  await expect(page.getByTestId("evaluation-score")).toHaveCount(0);
  for (let turn = 0; turn < 45; turn++) {
    await page.getByTestId("turn-end").click();
    await expect.poll(async () => (await active()).turns.length).toBe(turn + 1);
    await expect.poll(async () => !!(await active()).result ||
      await layout.getAttribute("data-opponent-ready") === "true", { timeout: 12000 }).toBe(true);
    if ((await active()).result) break;
  }
  const game = await active();
  expect(game.result).toMatch(/^(win|draw|loss)$/);
  expect(await page.evaluate(() => localStorage.getItem("starchess_ml_trial_v1"))).toBeNull();
  await page.goto("review?color=w&page=1");
  const report = page.getByRole("region", { name: "CPU trial results" });
  await expect(report).toContainText("A/B test fixtures · simulated results");
  await expect(report).toContainText("95%");
  const record = page.getByTestId("starchess-review-list").getByRole("listitem");
  await expect(record).toContainText("Trial opponent · " + (game.modelId === id ? "Challenger" : "Current Frozen"));
  await record.click();
  await expect(page.getByTestId("evaluation-score")).toBeVisible();
});

test("custom positions never enter the experiment", async ({ page }) => {
  const scfen = "SCFEN|4k3/8/8/8/8/8/8/4K3|44|32|P|G:33:33|B:3:3|Q:w:;b:";
  await page.goto("single?opponent=ml&scfen=" + encodeURIComponent(scfen));
  await expect(page.getByTestId("starchess-play-layout")).toHaveAttribute("data-opponent-ready", "true", { timeout: 12000 });
  expect(await page.evaluate(k => localStorage.getItem(k), key)).toBeNull();
});
