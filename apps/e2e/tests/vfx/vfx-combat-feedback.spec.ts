// SPEC: _spec/apps/starchess/timeline/cue-projection.puml, _spec/apps/starchess/architecture/board-entities.puml
import { expect, test, type Page } from "@playwright/test";

import { endScTurn, formatScFen, parseScFen } from "../../../../packages/starchess-core/src/index";
import { clearStorage, gotoScfen, settledPiece } from "./vfxHarness";

const rifle = '[data-attack-anim="marineRifle"]';
const question = '[data-part="marine-miss"]';
const intent = '[data-intent-dest="d3"], [data-intent-check="d3"]';

test.beforeEach(async ({ page }) => {
  await clearStorage(page);
});

for (const [scenario, seed] of [
  ["blank diagonal", "SCFEN|k7/8/8/8/8/8/4P3/4K3|23|33|P|G:33:33|B:8:8|Q:w:C=e2d3;b:C=a8b8"],
  ["gas escape", "SCFEN|k7/8/8/8/8/3p4/4P3/4K3|23|33|P|G:32:33|B:8:8|Q:w:C=e2d3;b:B=stimStep:d3:d2"],
] as const) {
  test(`Marine fires at empty d3 before asking ? after ${scenario}`, async ({ page }) => {
    await gotoScfen(page, seed);
    await expect(page.locator(intent).first()).toBeVisible();
    await page.getByTestId("turn-end").click();
    const shot = await page.locator(`${rifle}[data-square="e2"]`).evaluate((hull, selectors) => {
      const bubble = hull.querySelector(selectors.question)!;
      const muzzle = hull.querySelector('[data-part="muzzle-flash"]')!;
      const animations = hull.getAnimations({ subtree: true });
      const duration = Number(bubble.getAnimations()[0]!.effect!.getTiming().duration);
      const sample = (fraction: number) => {
        for (const animation of animations) animation.currentTime = fraction * duration;
        return [Number(getComputedStyle(muzzle).opacity), Number(getComputedStyle(bubble).opacity)];
      };
      return {
        early: sample(0.055),
        late: sample(0.55),
        text: bubble.textContent,
        stale: !!document.querySelector(selectors.intent),
        target: !!document.querySelector('[data-starchess-attack-layer] [data-square="d3"]'),
      };
    }, { question, intent });
    expect(shot).toEqual({ early: [1, 0], late: [0, 1], text: "?", stale: false, target: true });
    await expect(page.locator(question)).toHaveCount(0);
    await expect(settledPiece(page, "e2", "w p")).toBeVisible();
    await expect(settledPiece(page, "d3", "w p")).toHaveCount(0);
    if (scenario === "gas escape") await expect(settledPiece(page, "d2", "b p")).toBeVisible();
  });
}

test("a hit and a hidden enemy miss show just the successful rifle", async ({ page }) => {
  await gotoScfen(page, "SCFEN|k7/3p4/8/8/8/3p4/4P3/4K3|23|33|P|G:33:33|B:8:8|Q:w:C=e2d3;b:C=d7e6");
  await page.getByTestId("turn-end").click();
  await expect(page.locator(rifle)).toHaveAttribute("data-square", "e2");
  await expect(page.locator(question)).toHaveCount(0);
  await expect(page.locator(intent)).toHaveCount(0);
  await expect(settledPiece(page, "d3", "w p")).toBeVisible();
});

test("Review replays both misses and respects player vision after a rewind", async ({ page }) => {
  const start = parseScFen("SCFEN|k7/3p4/8/8/8/8/4P3/4K3|23|33|P|G:33:33|Q:w:C=e2d3;b:C=d7e6");
  const result = endScTurn(start);
  const record = {
    id: "two-misses", playerColor: "w", map: "eclipse", result: "draw",
    startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T00:00:10Z",
    scfens: [formatScFen({ ...start, queue: { actions: [] } }), formatScFen(result.next)],
    resolves: [result],
  };
  await page.evaluate(game => localStorage.setItem("starchess_match_history", JSON.stringify({ games: [game] })), record);
  await page.goto("review/two-misses");
  const next = page.getByTestId("review-turn-next");
  const position = page.getByRole("slider", { name: "Review position" });
  await next.click();
  await expect(page.locator(question)).toHaveCount(2);
  await expect(position).toHaveValue("1");
  await page.getByTestId("review-turn-prev").click();
  await expect(position).toHaveValue("0");
  await expect(page.locator(question)).toHaveCount(0);
  await page.getByTestId("vision-swatch-w").click();
  await next.click();
  await expect(page.locator(rifle)).toHaveAttribute("data-square", "e2");
  await expect(page.locator(question)).toHaveCount(1);
  await expect(position).toHaveValue("1");
});

const readImpacts = async (page: Page, part: string) => {
  const result = await page.waitForFunction((name) => {
    const impacts = [...document.querySelectorAll(`[data-part="${name}"]`)];
    if (!impacts.length) return;
    return impacts.map(impact => {
      const core = getComputedStyle(impact, "::before");
      const ring = getComputedStyle(impact, "::after");
      return {
        square: impact.closest("[data-square]")?.getAttribute("data-square"),
        color: ring.borderColor,
        core: core.backgroundImage,
        effect: [core.animationName, ring.animationName],
        wrecks: document.querySelectorAll("[data-death-phase]").length,
        duration: core.animationDuration,
        delay: core.animationDelay,
      };
    });
  }, part, { timeout: 8_000 });
  return (await result.jsonValue())!;
};

test("two mines burst in their owners' colors on a phone using lite effects", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 794 });
  await page.addInitScript(() => {
    localStorage.setItem("starchess_vfx_tier", JSON.stringify({ tier: "lite", probedAt: Date.now() }));
  });
  await gotoScfen(page, "SCFEN|k7/3p4/8/8/8/8/4P3/4K3|23|33|P|G:33:33|B:8:8|Q:w:C=e2e3;b:C=d7d6|M:w:d6;b:e3");
  await expect(page.locator("html")).toHaveAttribute("data-vfx-tier", "lite");
  await page.getByTestId("turn-end").click();
  const impacts = await readImpacts(page, "mine-frag");
  expect(impacts).toHaveLength(2);
  for (const [square, color] of [["e3", "rgb(170, 34, 34)"], ["d6", "rgb(59, 125, 216)"]]) {
    expect(impacts).toContainEqual(expect.objectContaining({
      square, color, core: expect.stringContaining(color), duration: "0.4s", delay: "0s", wrecks: 2,
    }));
  }
});

test("a mine chasing a Tank bursts at the landing square with the Hoverbike effect", async ({ page }) => {
  await gotoScfen(page, "SCFEN|7k/8/8/8/8/2p5/8/3NK3|23|33|P|G:33:33|Q:w:C=d1c3;b:C=h8h7");
  await page.getByTestId("turn-end").click();
  const [bike] = await readImpacts(page, "hoverbike-frag");
  expect(bike!.delay).toBe("0.25s");
  await gotoScfen(page, "SCFEN|7k/8/8/8/8/8/8/R3K3|23|33|P|G:33:33|M:b:a4|Q:w:C=a1a8;b:C=h8h7");
  await page.getByTestId("turn-end").click();
  const impacts = await readImpacts(page, "mine-frag");
  expect(impacts).toEqual([expect.objectContaining({
    square: "a8", effect: bike!.effect, delay: "0s", color: "rgb(170, 34, 34)",
  })]);
});

test("the mine achievement mirrors all twelve spikes in its transparent center", async ({ page }) => {
  const alpha = await page.evaluate(async () => {
    const image = new Image();
    image.src = "/starchess/achievements/mines.svg";
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 240;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(image, 0, 0, 240, 240);
    const sample = (angle: number, radius: number) => ctx.getImageData(
      120 + radius * Math.cos(angle), 120 + radius * Math.sin(angle), 1, 1,
    ).data[3];
    const spikes = Array.from({ length: 12 }, (_, i) => i * Math.PI / 6);
    return {
      center: sample(0, 0),
      tips: spikes.map(angle => sample(angle, 40)),
      valleys: spikes.map(angle => sample(angle + Math.PI / 12, 40)),
      rim: spikes.map(angle => sample(angle, 66)),
    };
  });
  expect(alpha.center).toBe(0);
  expect(alpha.tips).toEqual(Array(12).fill(0));
  expect(alpha.valleys).toEqual(Array(12).fill(255));
  expect(alpha.rim).toEqual(Array(12).fill(255));
});
