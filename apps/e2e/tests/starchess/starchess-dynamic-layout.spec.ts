// SPEC: _spec/apps/starchess/screens.puml
import { expect, test } from "@playwright/test";

const WIN = "SCFEN|4k3/4Q3/8/8/8/8/8/4K3|5|31|P|G:11:11|Q:w:C=e7e8;b:";

test.use({ viewport: { width: 560, height: 420 }, reducedMotion: "reduce" });

test("dynamic tutorial fits two narration rows and a trailing Next in the banner", async ({ page }) => {
  const banner = page.getByTestId("mobile-banner");
  const narration = banner.getByRole("region", { name: "Coach narration" });

  await page.goto("tutorial/resolve/combat-chain");
  await expect(narration).toContainText("Replay it");
  const phaseNav = page.locator(".mobile-sub-banner");
  await phaseNav.getByTestId("review-turn-next").click();
  await expect(phaseNav).toContainText("Turn 1 · Check");

  await page.goto("tutorial/live-play/live-play-defense-1");
  await expect(banner.getByTestId("turn-end")).toBeVisible();
  await expect(narration).toBeVisible();

  await page.setViewportSize({ width: 480, height: 420 });
  await page.goto("tutorial/specials/cc");
  await expect(narration).toContainText("Drag and drop");
  const textRows = await narration.evaluate(
    (el) => el.clientHeight / parseFloat(getComputedStyle(el).lineHeight),
  );
  expect(textRows).toBe(2);
  await narration.hover();
  await page.mouse.wheel(0, 64);
  await expect.poll(() => narration.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

  await page.goto("tutorial/fog/king");
  await expect(narration).toContainText("Try moving your King");
  await page.locator("[data-board-grid] [data-square=d4]").click();
  await page.locator("[data-board-grid] [data-square=c3]").click();
  const next = banner.getByRole("button", { name: /Next lesson/ });
  await expect(next).toHaveText("Next >");
  const bannerBox = (await banner.boundingBox())!;
  const nextBox = (await next.boundingBox())!;
  const trailingGap = bannerBox.x + bannerBox.width - nextBox.x - nextBox.width;
  expect(trailingGap).toBeGreaterThanOrEqual(0);
  expect(trailingGap).toBeLessThanOrEqual(16);
  expect(nextBox.y).toBeGreaterThanOrEqual(bannerBox.y);
  expect(nextBox.y + nextBox.height).toBeLessThanOrEqual(bannerBox.y + bannerBox.height);
  await next.click();
  await expect(page).toHaveURL(/\/tutorial\/fog\/pawn$/);

  const guide = page.getByTestId("tutorial-guide-bubble");
  for (const size of [{ width: 600, height: 900 }, { width: 1280, height: 900 }]) {
    await page.setViewportSize(size);
    await expect(guide).toBeVisible();
    await expect(banner.getByTestId("tutorial-guide-bubble")).toHaveCount(0);
  }
  await guide.getByRole("button", { name: "Dismiss message" }).click();
  await page.setViewportSize({ width: 560, height: 420 });
  await expect(banner).toHaveAttribute("data-fill", "true");
  await expect(guide).toHaveCount(0);
});

test("dynamic review shares GasRack's anchor and steps through the replay", async ({ page }) => {
  await page.goto(`single?team=w&opponent=strategic&map=eclipse&scfen=${encodeURIComponent(WIN)}`);
  const rack = page.getByTestId("starchess-gas-deploy-dynamic");
  await expect(rack).toBeVisible();
  const rackBox = (await rack.boundingBox())!;
  await page.getByTestId("turn-end").click();
  await page.getByTestId("achievements-continue").click();
  await page.getByTestId("match-result-replay").click();

  const nav = page.getByRole("navigation", { name: "Replay navigation" });
  await expect(nav).toBeVisible();
  const navBox = (await nav.boundingBox())!;
  expect(navBox.x + navBox.width).toBeCloseTo(rackBox.x + rackBox.width);
  expect(navBox.y + navBox.height).toBeCloseTo(rackBox.y + rackBox.height);
  const prev = page.getByTestId("review-turn-prev");
  const next = page.getByTestId("review-turn-next");
  const caption = nav.getByTestId("review-dock-caption");
  await expect(nav.getByTestId("review-turn-prev")).toBeDisabled();
  await expect(caption).toHaveText("Start");
  await expect(next).toHaveCount(1);
  await next.click();
  await expect(next).toBeDisabled();
  await expect(caption).toHaveText("Turn 1");
  await prev.click();
  await expect(caption).toHaveText("Start");
  await page.keyboard.press("ArrowRight");
  await expect(caption).toHaveText("Turn 1");

  await page.setViewportSize({ width: 600, height: 900 });
  await expect(nav).toHaveCount(0);
  await expect(page.getByTestId("hud-dock").getByTestId("review-turn-next")).toBeVisible();

  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(nav).toHaveCount(0);
  await expect(page.locator('[data-region="top"]').getByTestId("review-turn-next")).toBeVisible();
});
