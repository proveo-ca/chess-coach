// SPEC: _spec/packages/starchess-core/gas-phase-vacancy.puml
import { expect, test, type Page } from "@playwright/test";

import { settledPieceAt } from "./helpers";

/**
 * Command Center deploy over an ally unit — the drop replaces the occupant
 * (victim recorded), resolving to the deployed unit on the square.
 */
const gotoScfen = async (page: Page, scfen: string) => {
  await page.goto(`single?scfen=${encodeURIComponent(scfen)}`);
  await expect(page.getByTestId("starchess-board-chrome")).toBeVisible({ timeout: 20_000 });
  // Deep links can seat a milestone turn — clear its broadcast first.
  const bubble = page.getByTestId("turn-bonus-bubble");
  const shown = await bubble
    .waitFor({ state: "visible", timeout: 500 })
    .then(() => true)
    .catch(() => false);
  if (shown) {
    await bubble.click();
    await expect(page.getByTestId("turn-bonus-bubble")).toBeHidden({ timeout: 2_000 });
  }
};

/** Drag a gas canister from the rack and release it over `square`. */
const dropGasOn = async (page: Page, square: string) => {
  const rack = page.getByTestId("gas-deploy").locator("button").first();
  await rack.scrollIntoViewIfNeeded();
  const from = await rack.boundingBox();
  const to = await page.locator(`[data-square='${square}']`).boundingBox();
  if (!from || !to) throw new Error("no rack/square box");
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  const [tx, ty] = [to.x + to.width / 2, to.y + to.height / 2];
  const [fx, fy] = [from.x + from.width / 2, from.y + from.height / 2];
  for (let i = 1; i <= 8; i++) {
    await page.mouse.move(fx + ((tx - fx) * i) / 8, fy + ((ty - fy) * i) / 8);
  }
  await page.mouse.up();
};

test.describe("StarChess deployment onto an occupied square", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("./");
    await page.evaluate(() => localStorage.clear());
  });

  test("the Command Center lesson retries a miss and rewards intercepting the Marine on d2", async ({ page }) => {
    await page.goto("tutorial/specials/cc");
    const deploy = async (square: string) => {
      await dropGasOn(page, "e1");
      await expect(page.getByTestId("deploy-modal")).toBeVisible();
      await page.getByTestId("deploy-modal").locator("button[data-spawn-piece='n']").click();
      await page.locator(`[data-spawn-target][data-square='${square}']`).click();
    };
    await deploy("f2");
    const retry = page.getByTestId("tutorial-selena-retry");
    await expect(retry).toBeVisible({ timeout: 15_000 });
    await expect(settledPieceAt(page, "d2", "b p")).toBeVisible();
    await expect(page.getByTestId("tutorial-next-lesson")).toHaveCount(0);
    await retry.click();
    await deploy("d2");
    await expect(settledPieceAt(page, "d2", "w n")).toBeVisible({ timeout: 15_000 });
    await expect(settledPieceAt(page, "d2", "b p")).toHaveCount(0);
    await expect(page.getByTestId("tutorial-next-lesson")).toBeVisible({ timeout: 15_000 });
  });

  test("CC deploys a hoverbike onto an ally Marine — e6 becomes the bike", async ({
    page,
  }) => {
    // White CC e5, white Marine e6, banked minerals for the bike (cost 3).
    const scfen =
      "SCFEN|4k3/8/4P3/4K3/8/8/8/8|11|33|P|G:12:22|B:4:4|Q:w:;b:";
    await gotoScfen(page, scfen);
    await expect(settledPieceAt(page, "e5", "w k")).toBeVisible();
    await expect(settledPieceAt(page, "e6", "w p")).toBeVisible();

    // Gas onto the Command Center opens the deploy picker.
    await dropGasOn(page, "e5");
    await expect(page.getByTestId("deploy-modal")).toBeVisible({ timeout: 5_000 });

    // Pick the hoverbike, then take the ally-occupied ring square.
    await page.locator("[data-testid='deploy-modal'] button[data-spawn-piece='n']").click();
    const allyTarget = page.locator("[data-spawn-target][data-square='e6']");
    await expect(allyTarget).toBeVisible({ timeout: 5_000 });
    await allyTarget.click();

    // Deployed bike replaces the Marine on End.
    await page.getByTestId("turn-end").click();
    await expect(settledPieceAt(page, "e6", "w n")).toBeVisible({ timeout: 15_000 });
    await expect(settledPieceAt(page, "e6", "w p")).toHaveCount(0);
  });

  test("Hoverbike lands on d4 while the enemy Marine escapes to d3 with gas", async ({ page }) => {
    await gotoScfen(page, "SCFEN|4k3/8/8/8/3pK3/8/8/8|11|33|P|G:21:22|B:4:4|Q:w:;b:B=stimStep:d4:d3");
    await expect(settledPieceAt(page, "d4", "b p")).toBeVisible();
    await dropGasOn(page, "e4");
    await page.getByTestId("deploy-modal").locator("button[data-spawn-piece='n']").click();
    await page.locator("[data-spawn-target][data-square='d4']").click();
    await page.getByTestId("turn-end").click();

    await expect(settledPieceAt(page, "d4", "w n")).toBeVisible({ timeout: 15_000 });
    await expect(settledPieceAt(page, "d3", "b p")).toBeVisible();
    await expect.poll(() => page.evaluate(() =>
      JSON.parse(localStorage.getItem("starchess_match_session") ?? "null")?.scfen?.split("|")[1],
    )).toBe("4k3/8/8/8/3NK3/3p4/8/8");
  });
});
