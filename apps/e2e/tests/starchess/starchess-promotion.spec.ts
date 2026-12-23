// SPEC: _spec/apps/starchess/timeline/cue-projection.puml
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { addScAction, endScTurn, formatScFen, parseScFen } from "../../../../packages/starchess-core/src/index";
import { settledPieceAt } from "./helpers";

const tracePromotion = (page: Page) => page.evaluateHandle(() => {
  const seen = new WeakSet<Element>();
  const frames: string[] = [];
  const observer = new MutationObserver(() => {
    const selector = "[data-move-id^='pw'], [data-deploy-piece='q'], [data-move-piece='q']";
    for (const el of document.querySelectorAll<HTMLElement>(selector)) {
      if (seen.has(el)) continue;
      seen.add(el);
      if (el.dataset.deployPiece) {
        const file = Math.round(el.offsetLeft / el.offsetWidth);
        const rank = 8 - Math.round(el.offsetTop / el.offsetHeight);
        frames.push(`deploy:${"abcdefgh"[file]}${rank}`);
      } else {
        frames.push(`${el.dataset.movePiece === "q" ? "ship" : "walk"}:${el.dataset.square}`);
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  return () => {
    observer.disconnect();
    return frames;
  };
});

test("Review deploys the BattleShip on c1 before its move to c2 and next-turn capture on d2", async ({ page }) => {
  const start = parseScFen("SCFEN|3nk3/2pppp2/8/8/8/8/2pPPP2/4K3|4|33|P|G:10:11|Q:w:;b:B=stimStep:c2:c1:q,C=c1c2");
  const promotion = endScTurn(start);
  const capture = endScTurn(addScAction({
    snapshot: promotion.next,
    action: { timing: "C", kind: "classical", color: "b", from: "c2", to: "d2" },
  }).snapshot);
  const game = {
    id: "promotion", map: "vermeer", playerColor: "w", result: "loss",
    startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T00:00:30Z",
    scfens: [formatScFen({ ...start, queue: { actions: [] } }), formatScFen(promotion.next), formatScFen(capture.next)],
    resolves: [promotion, capture],
  };
  await page.addInitScript(record => localStorage.setItem("starchess_match_history", JSON.stringify({ games: [record] })), game);
  await page.goto("review/promotion");
  const position = page.getByRole("slider", { name: "Review position" });
  await expect(position).toHaveValue("0");
  const frames = await tracePromotion(page);
  await page.getByTestId("review-turn-next").click();
  await expect(position).toHaveValue("1", { timeout: 15_000 });
  expect(await frames.evaluate(stop => stop())).toEqual(["walk:c1", "deploy:c1", "ship:c1"]);
  await expect(settledPieceAt(page, "c1", "b q")).toHaveCount(0);
  await expect(settledPieceAt(page, "c2", "b q")).toBeVisible();
  await page.getByTestId("review-turn-next").click();
  await expect(position).toHaveValue("2", { timeout: 15_000 });
  await expect(settledPieceAt(page, "c2", "b q")).toHaveCount(0);
  await expect(settledPieceAt(page, "d2", "b q")).toBeVisible();
});

/** Canonical deep link: baseURL is `/starchess/`. */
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

test.describe("StarChess promotion vs spider mine", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("./");
    await page.evaluate(() => localStorage.clear());
  });

  test("promoting onto enemy mine: Marine dies, no BattleShip deploy", async ({ page }) => {
    // White Marine e7 → e8=q; black mine on e8; Command Center safe on a8.
    const scfen =
      "SCFEN|k7/4P3/8/8/8/8/8/4K3|1|33|P|G:11:11|M:b:e8|Q:w:C=e7e8q;b:";
    await gotoScfen(page, scfen);
    await expect(page.getByTestId("turn-queue")).toContainText(/e7→e8/);
    const frames = await tracePromotion(page);
    await page.getByTestId("turn-end").click();
    await expect(page.getByTestId("live-turn-chip")).toHaveText(/Turn\D+2$/, { timeout: 15_000 });
    expect(await frames.evaluate(stop => stop())).toEqual([]);
    await expect(settledPieceAt(page, "e8", "w q")).toHaveCount(0);
    await expect(settledPieceAt(page, "e8", "w p")).toHaveCount(0);
    await expect(settledPieceAt(page, "e7", "w p")).toHaveCount(0);
    // White Command Center still present.
    await expect(
      page.locator(
        "[data-square='e1'] [data-piece-inline='k'], [data-square='e1'] img[alt='w k']",
      ),
    ).toBeVisible({ timeout: 5_000 });
  });

  test("clean promotion deploys the chosen unit", async ({ page }) => {
    const scfen =
      "SCFEN|k7/4P3/8/8/8/8/8/4K3|1|33|P|G:11:11|Q:w:C=e7e8q;b:";
    await gotoScfen(page, scfen);
    await page.getByTestId("turn-end").click();
    await expect(settledPieceAt(page, "e8", "w q")).toBeVisible({
      timeout: 15_000,
    });
    await expect(settledPieceAt(page, "e7", "w p")).toHaveCount(0);
  });
});
