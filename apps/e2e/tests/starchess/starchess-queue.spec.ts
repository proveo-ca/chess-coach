// SPEC: _spec/packages/starchess-core/gas-phase-vacancy.puml
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { settledPieceAt } from "./helpers";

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

test.describe("StarChess queue edit + gas Marine", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("./");
    await page.evaluate(() => localStorage.clear());
  });

  test("queue classical shows C chip then X removes it", async ({ page }) => {
    const scfen =
      "SCFEN|4k3/8/8/8/8/8/4P3/4K3|11|33|P|G:22:22|Q:w:C=e2e3;b:";
    await gotoScfen(page, scfen);
    const queue = page.getByTestId("turn-queue");
    await expect(queue).toContainText(/e2→e3/);
    await page.getByTestId("queue-remove-0").click();
    await expect(queue).not.toContainText(/e2→e3/);
  });

  test("queue special shows B chip then X refunds gas", async ({ page }) => {
    // Tier-2 turn: rem 1 + spent 1 = income 2.
    const scfen =
      "SCFEN|4k3/8/8/8/8/8/4P3/4K3|11|33|P|G:12:22|Q:w:B=stimStep:e2:e3;b:";
    await gotoScfen(page, scfen);
    const queue = page.getByTestId("turn-queue");
    await expect(queue).toContainText(/e2→e3|stimStep/i);
    // Intent canister on the gas-armed unit (top-right badge).
    await expect(page.locator("[data-square='e2'][data-intent-canister]")).toBeVisible();
    await expect(page.locator("[data-square='e2'] .intentCanister, [data-square='e2'] [class*='intentCanister']")).toBeVisible();
    const chrome = page.getByTestId("starchess-board-chrome");
    await expect(chrome).toBeVisible();
    await page.getByTestId("queue-remove-0").click();
    await expect(queue).not.toContainText(/stimStep/i);
    await expect(page.locator("[data-square='e2'][data-intent-canister]")).toHaveCount(0);
  });

  test("opposing gas steps kill both Marines on d6 before the Command Center moves", async ({ page }) => {
    const scfen = "SCFEN|4k3/2pp4/5p2/3Pp3/4P3/b7/2P2P2/3NK3|2|33|P|G:00:11|B:2:2|Q:w:B=stimStep:d5:d6,C=d5d6;b:B=stimStep:d7:d6,C=e8f7|U:d5f6";
    await page.goto(`single?team=b&opponent=ml&scfen=${encodeURIComponent(scfen)}`);
    await page.getByTestId("turn-end").click();
    await expect.poll(() => page.evaluate(() =>
      JSON.parse(localStorage.getItem("starchess_match_session") ?? "null")?.scfen.split("|").slice(1, 3)),
    { timeout: 15_000 }).toEqual(["8/2p2k2/5p2/4p3/4P3/b7/2P2P2/3NK3", "3"]);
    await expect(settledPieceAt(page, "f7", "b k")).toBeVisible({ timeout: 15_000 });
    for (const at of ["d5", "d6", "d7"]) {
      await expect(settledPieceAt(page, at, "w p")).toHaveCount(0);
      await expect(settledPieceAt(page, at, "b p")).toHaveCount(0);
    }
  });

  test("stimStep gas then classical End advances two ranks", async ({ page }) => {
    // Pre-queued B+C: e2 gas→e3 then classical rewrite → e4 (rem 1 + spent 1).
    const scfen =
      "SCFEN|4k3/8/8/8/8/8/4P3/4K3|11|33|P|G:12:22|Q:w:B=stimStep:e2:e3,C=e2e3;b:";
    await gotoScfen(page, scfen);
    await page.getByTestId("turn-end").click();
    await expect(settledPieceAt(page, "e4", "w p")).toBeVisible({
      timeout: 15_000,
    });
    await expect(settledPieceAt(page, "e2", "w p")).toHaveCount(0);
    await expect(settledPieceAt(page, "e3", "w p")).toHaveCount(0);
  });

  test("classical then stimStep gas End advances two ranks", async ({ page }) => {
    const scfen =
      "SCFEN|4k3/8/8/8/8/8/4P3/4K3|11|33|P|G:12:22|Q:w:C=e2e3,F=stimStep:e2:e3;b:";
    await gotoScfen(page, scfen);
    await page.getByTestId("turn-end").click();
    await expect(settledPieceAt(page, "e4", "w p")).toBeVisible({
      timeout: 15_000,
    });
  });

  test("board click queues C from gas landing then End", async ({ page }) => {
    // Gas e2→e3 queued; click e3 → e4 classical from post-B square.
    const scfen =
      "SCFEN|4k3/8/8/8/8/8/4P3/4K3|1|33|P|G:01:11|B:3:3|Q:w:B=stimStep:e2:e3;b:";
    await gotoScfen(page, scfen);
    await page.locator("[data-square='e3']").click();
    await page.locator("[data-square='e4']").click();
    await expect(page.getByTestId("turn-queue")).toContainText(/e3→e4/, {
      timeout: 3_000,
    });
    await page.getByTestId("turn-end").click();
    await expect(settledPieceAt(page, "e4", "w p")).toBeVisible({
      timeout: 15_000,
    });
  });
});
