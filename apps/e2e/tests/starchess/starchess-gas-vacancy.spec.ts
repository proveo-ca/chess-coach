// SPEC: _spec/packages/starchess-core/gas-phase-vacancy.puml
import { expect, test, type Page } from "@playwright/test";

import { settledPieceAt } from "./helpers";

const plan = async (page: Page, placement: string, orders: string, reply = "C=a8b8") => {
  const scfen = `SCFEN|${placement}|23|33|P|G:33:33|B:8:8|Q:w:${orders};b:${reply}`;
  await page.goto(`single?scfen=${encodeURIComponent(scfen)}`);
  await expect(page.getByTestId("starchess-board-chrome")).toBeVisible({ timeout: 20_000 });
};

const dropGas = async (page: Page, square: string) => {
  const rack = await page.getByTestId("gas-deploy").locator("button").first().boundingBox();
  const target = await page.locator(`[data-square='${square}']`).boundingBox();
  if (!rack || !target) throw new Error("Gas rack or target square is missing");
  await page.mouse.move(rack.x + rack.width / 2, rack.y + rack.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 });
  await page.mouse.up();
};

test("Extra Step follows a Mecha that captures in C", async ({ page }) => {
  await plan(page, "k7/8/8/8/3n4/4B3/4P3/4K3", "");
  await page.locator("[data-board-grid] [data-square='e3']").click();
  await page.locator("[data-board-grid] [data-square='d4']").click();
  await expect(page.getByTestId("turn-queue")).toContainText("e3→d4");
  await dropGas(page, "e2");
  await expect(page.getByTestId("turn-queue")).toContainText("e2→e3");
  await expect(page.locator("[data-square='e3'][data-intent-canister]")).toBeVisible();
  await page.getByTestId("turn-end").click();
  await expect(settledPieceAt(page, "e3", "w p")).toBeVisible({ timeout: 15_000 });
  await expect(settledPieceAt(page, "d4", "w b")).toBeVisible();
});

test("a Mecha aiming into fog offers the same Extra Step with or without a Command Center on a7", async ({ page }) => {
  for (const [ranks, reply] of [["8/k7", "C=a7a8"], ["7k/8", "C=h8g8"]] as const) {
    await plan(page, `${ranks}/8/8/8/4B3/4P3/K7`, "C=e3a7", reply);
    await expect(settledPieceAt(page, "a7", "b k")).toHaveCount(0);
    await dropGas(page, "e2");
    await expect(page.getByTestId("turn-queue")).toContainText("e2→e3");
    await expect(page.locator("[data-square='e3'][data-intent-canister]")).toBeVisible();
    await page.getByRole("button", { name: /Remove .*e2→e3/ }).click();
    await expect(page.getByTestId("turn-queue")).toContainText("e3→a7");
  }
});

test("after a Marine capture the F chip, cancel button and ghost follow the capture file", async ({ page }) => {
  await plan(page, "k7/8/8/8/8/3pB3/4P3/4K3", "C=e2d3");
  await dropGas(page, "d3");
  const queue = page.getByTestId("turn-queue");
  await expect(queue).toContainText("d3→d4");
  await expect(queue).not.toContainText("e2→e3");
  const ghost = page.locator("[data-square='d4'][data-intent-dest][data-intent-canister]");
  await expect(ghost).toBeVisible();
  await expect(page.locator("[data-square='e3'][data-intent-dest]")).toHaveCount(0);
  await queue.getByRole("button", { name: /Remove .*d3→d4/ }).click();
  await expect(ghost).toHaveCount(0);
  await expect(queue).toContainText("e2→d3");
  await dropGas(page, "d3");
  await page.getByTestId("turn-end").click();
  await expect(settledPieceAt(page, "d4", "w p")).toBeVisible({ timeout: 15_000 });
  await expect(settledPieceAt(page, "e3", "w b")).toBeVisible();
});

for (const timing of ["B", "F"]) {
  test(`two consecutive Extra Steps follow the departing Marine in ${timing}`, async ({ page }) => {
    await plan(page, "k7/8/8/8/8/4P3/4P3/4K3", timing === "B" ? "" : "C=e1d1");
    await dropGas(page, "e3");
    await dropGas(page, "e2");
    const queue = page.getByTestId("turn-queue");
    await expect(queue).toContainText("e3→e4");
    await expect(queue).toContainText("e2→e3");
    await page.getByTestId("turn-end").click();
    const backRank = timing === "B" ? "4K3" : "3K4";
    await expect.poll(() => page.evaluate(() =>
      JSON.parse(localStorage.getItem("starchess_match_session") ?? "null")?.scfen?.split("|").slice(1, 3)),
    { timeout: 15_000 }).toEqual([`1k6/8/8/8/4P3/4P3/8/${backRank}`, "24"]);
    for (const square of ["e4", "e3"]) {
      const marine = settledPieceAt(page, square, "w p");
      await expect(marine).toHaveCount(1);
      await expect(marine).toBeVisible();
    }
    await expect(settledPieceAt(page, "e2", "w p")).toHaveCount(0);
  });
}
