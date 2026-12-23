// SPEC: _spec/ml-webgpu-policy.puml
import { expect, test } from "@playwright/test";

const frozen = "dec3187087734463557ebec0d274a7295d0c5d67e597f8aed2edb0affa64fe13";
type Plan = { backend: string; modelId: string; rows?: number };

test.skip(process.env.STARC_PRODUCTION_WEBGPU !== "1", "Requires the production WebGPU build on a GPU browser");
test.use({ serviceWorkers: "block" });

for (const blocked of [false, true]) {
  test(blocked ? "blocked WebLLM download keeps the frozen CPU worker" : "frozen worker warms WebLLM during normal play", async ({ page }) => {
    const engine = /\/starchess\/ml-policy\/[a-f0-9]{64}\/engine\.js$/;
    const requests: string[] = [];
    page.on("request", request => requests.push(request.url()));
    if (blocked) await page.route(engine, route => route.abort("blockedbyclient"));
    await page.addInitScript(() => {
      const plans: Plan[] = [];
      Object.assign(window, { plans });
      window.Worker = class extends Worker {
        constructor(url: URL | string, options?: WorkerOptions) {
          super(url, options);
          this.addEventListener("message", ({ data }) => {
            if (data.kind === "plan") plans.push({ backend: data.backend, modelId: data.modelId, rows: data.rows });
          });
        }
      };
    });

    const plans = () => page.evaluate(() => (window as Window & { plans?: Plan[] }).plans ?? []);
    await page.goto("single?opponent=ml&team=w");
    const layout = page.getByTestId("starchess-play-layout");
    await expect(layout).toHaveAttribute("data-opponent-ready", "true", { timeout: 8000 });
    expect(await plans()).toMatchObject([{ backend: "cpu", modelId: frozen }]);
    await expect.poll(() => requests.filter(url => engine.test(url))).toHaveLength(1);
    for (let turn = 1; turn <= 4; turn++) {
      await page.getByTestId("turn-end").click();
      await expect(layout).toHaveAttribute("data-opponent-plan", "ml");
      await expect.poll(plans, { timeout: 10000 }).toHaveLength(turn + 1);
      const replies = await plans();
      const last = replies[turn];
      expect(last.modelId).toBe(frozen);
      if (blocked) expect(last.backend).toBe("cpu");
      else if (last.backend === "webllm") break;
    }
    const replies = await plans();
    console.log("Production worker plans", JSON.stringify(replies));
    if (!blocked) {
      expect(replies.at(-1)?.backend).toBe("webllm");
      expect(replies.at(-1)?.rows).toBeGreaterThan(0);
    }
    expect(requests.filter(url => engine.test(url))).toHaveLength(1);
    expect(requests.some(url => url.includes("__trial"))).toBe(false);
    expect(await page.evaluate(() => Object.keys(localStorage).some(key => key.startsWith("starchess_ml_trial")))).toBe(false);
    await expect(page.getByText(/WebLLM|Trial opponent/)).toHaveCount(0);
  });
}
