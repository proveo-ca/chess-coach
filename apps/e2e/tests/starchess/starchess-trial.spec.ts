// SPEC: _spec/ml-blind-trial.puml, _spec/ml-webgpu-policy.puml
import { createHash } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

const id = process.env.STARC_TRIAL_ID ?? "";
const gpu = process.env.STARC_WEBGPU === "1";
const backend = gpu ? "webllm" : "cpu";
const key = gpu ? "starchess_ml_trial_diagnostic_webllm_v1" : "starchess_ml_trial_diagnostic_v1";
test.skip(!/^[a-f0-9]{64}$/.test(id), "Requires the isolated trial-qa Vite server");
test.describe.configure({ mode: "serial" });

const hardware = gpu && process.env.STARC_SOFTWARE_GPU !== "1" && /^[a-f0-9]{64}$/.test(id);
const report = resolve(__dirname, "../../../../.cache/ml/browser-" + id + "/hardware.json");
let evidence: string | undefined;
let passed = 0;
test.beforeAll(() => {
  if (hardware) rmSync(report, { force: true });
});
test.afterEach(({}, info) => {
  if (info.status === "passed") passed++;
});
test.afterAll(() => {
  if (!hardware || !evidence || passed !== 4) return;
  const partial = report + "." + process.pid;
  writeFileSync(partial, evidence, { flag: "wx", mode: 0o600 });
  renameSync(partial, report);
});

test.beforeEach(async ({ context, baseURL }) => {
  if (gpu && process.env.STARC_SOFTWARE_GPU === "1") {
    const origin = new URL(baseURL!).origin;
    await context.route("**/*", route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.abort("blockedbyclient"));
  }
});

test("both workers reproduce Arena fixtures within the planning budget", async ({ page }, testInfo) => {
  const path = resolve(__dirname, "../../../../.cache/ml/browser-" + id + "/fixtures.json");
  const fixtures = JSON.parse(readFileSync(path, "utf8"));
  const checkpoint = readFileSync(resolve(path, "../checkpoint.json"), "utf8");
  const expanded = ["expanded", "expanded-v2"].includes(JSON.parse(checkpoint).variant);
  const measurements = [];
  let prefix = "";
  page.on("console", message => { if (message.type() === "error") console.error(message.text()); });
  if (gpu) {
    await page.route(/\/starchess\/__trial\/[a-f0-9]{64}\/engine\.js$/, async route => {
      if (new URL(route.request().url()).origin !== new URL(page.url()).origin) return route.abort("blockedbyclient");
      prefix = new URL(route.request().url()).pathname.slice(0, -"engine.js".length);
      const response = await route.fetch({ maxRedirects: 0 });
      const capture = `
        {
          const request = GPUAdapter.prototype.requestDevice;
          GPUAdapter.prototype.requestDevice = async function (...args) {
            const device = await request.apply(this, args);
            const { vendor, architecture, description, isFallbackAdapter } = device.adapterInfo ?? this.info;
            self.postMessage({ kind: "adapter", vendor, architecture, description, isFallbackAdapter });
            return device;
          };
        }
      `;
      await route.fulfill({ response, body: capture + await response.text() });
    });
  }
  await page.goto("./");
  for (const arm of ["frozen", "challenger"] as const) {
    prefix = "";
    const { startup, rows, adapters } = await page.evaluate(async ({ fixtures, name, gpu }) => {
      const cold = performance.now();
      const worker = new Worker("/starchess/src/ml/opponent.worker.ts?worker_file&type=module", { type: "module", name });
      const adapters: { vendor: string; architecture: string; description: string; isFallbackAdapter: boolean }[] = [];
      const receive = () => new Promise<{
        kind: string; actions: unknown; modelId: string; backend: string; maxError?: number; rows?: number;
      }>((resolve, reject) => {
        worker.onmessage = event => {
          if (event.data.kind === "adapter") adapters.push(event.data);
          else resolve(event.data);
        };
        worker.onerror = event => reject(new Error(event.message));
      });
      const rows = [];
      try {
        if ((await receive()).kind !== "ready") throw new Error("Worker unavailable");
        const startup = performance.now() - cold;
        for (let round = 0; round < (gpu ? 4 : 1); ++round) {
          for (const [i, { snapshot, seed, context }] of fixtures.entries()) {
            const start = performance.now();
            const audit = gpu && round === 3;
            worker.postMessage({ requestId: rows.length, snapshot, seed, context, audit });
            const response = await receive();
            rows.push({ ...response, i, audit, elapsed: performance.now() - start });
          }
        }
        return { startup, rows, adapters };
      } finally { worker.terminate(); }
    }, { fixtures, name: arm === "challenger" ? id : "reference", gpu });
    if (gpu) {
      expect(adapters.length).toBeGreaterThan(0);
      if (process.env.STARC_SOFTWARE_GPU !== "1") for (const info of adapters) {
        expect(info.isFallbackAdapter).toBe(false);
        expect([info.vendor, info.architecture, info.description].join(" ")).not.toMatch(/swiftshader|llvmpipe|software|lavapipe/i);
      }
    }
    const times = rows.filter(r => !r.audit).map(r => r.elapsed).sort((a, b) => a - b);
    const audit = rows.filter(r => r.audit);
    const stats = {
      arm, backend, adapters, prefix, startup, samples: times.length, p50: times[Math.ceil(times.length * .5) - 1],
      p95: times[Math.ceil(times.length * .95) - 1], max: times.at(-1),
      scored: audit.reduce((n, r) => n + (r.rows ?? 0), 0),
      maxError: Math.max(0, ...audit.map(r => r.maxError ?? 0)),
    };
    console.log("Planner qualification", JSON.stringify(stats));
    measurements.push(stats);
    await testInfo.attach(arm, { body: JSON.stringify(stats), contentType: "application/json" });
    expect(startup).toBeLessThan(4000);
    expect(fixtures.length).toBe(8);
    expect(times).toHaveLength(gpu ? 24 : 8);
    for (const row of rows) {
      expect(row.kind).toBe("plan");
      expect(row.backend).toBe(backend);
      expect(row.actions).toEqual(fixtures[row.i][arm]);
      expect(row.modelId).toBe(arm === "challenger" ? id : "dec3187087734463557ebec0d274a7295d0c5d67e597f8aed2edb0affa64fe13");
      if (row.audit) {
        expect(row.rows).toBe(arm === "challenger" && expanded ? 256 : 12);
        expect(row.maxError).toBeLessThan(1e-4);
      } else expect(row.elapsed).toBeLessThan(500);
    }
  }
  if (hardware) {
    const hash = (input: string) => createHash("sha256").update(input).digest("hex");
    evidence = JSON.stringify({
      suite: "starchess.hardware.v1", id, checkpoint: hash(checkpoint), fixtures: hash(JSON.stringify(fixtures)), measurements,
    });
  }
});

test("Vermeer starts from the menu and resumes the same blinded ML assignment", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem("starchess_tutorial_cleared", "true"));
  await page.goto("./");
  await page.getByText("Single Player", { exact: true }).click();
  await page.getByTestId("map-swatch-vermeer").click();
  await page.getByTestId("new-game-opponent").selectOption("ml");
  await page.getByTestId("new-game-start").click();
  await expect(page).toHaveURL(/\/single\?map=vermeer&team=w&opponent=ml$/);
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
  expect(game.telemetry).toHaveLength(2);
  for (const sample of game.telemetry) {
    expect(sample.backend).toBe(backend);
    expect(sample.fallback).toBeNull();
    expect(sample.elapsedMs).toBeLessThanOrEqual(500);
  }
  expect(game.result).toBeNull();
  expect(errors).toEqual([]);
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
  await expect(page.getByRole("region", { name: gpu ? "WebLLM trial results" : "CPU trial results" })).toHaveCount(0);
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
  const report = page.getByRole("region", { name: gpu ? "WebLLM trial results" : "CPU trial results" });
  await expect(report).toContainText("A/B test fixtures · simulated results");
  await expect(report).toContainText("95%");
  await expect(report).toContainText((gpu ? "WebLLM" : "CPU") + " p95");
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
