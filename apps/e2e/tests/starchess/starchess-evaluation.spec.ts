// SPEC: _spec/ml-live-evaluation.puml
import { expect, test } from "@playwright/test";

const WIN = "SCFEN|4k3/4Q3/8/8/8/8/8/4K3|5|31|P|G:11:11|Q:w:C=e7e8;b:";

const desktop = { width: 1280, height: 900 };
const smallScreens = [{ width: 390, height: 844 }, { width: 560, height: 420 }];
test.use({ viewport: desktop, contextOptions: { reducedMotion: "reduce" } });

test("only Review shows full position scores and seeks with the graph", async ({ page }) => {
  await page.goto(`single?team=w&opponent=strategic&map=eclipse&scfen=${encodeURIComponent(WIN)}`);
  const end = page.getByTestId("turn-end");
  await expect(end).toBeVisible();
  const score = page.getByTestId("evaluation-score");
  const open = page.getByRole("button", { name: /Open position evaluation/ });
  for (const viewport of [...smallScreens, desktop]) {
    await page.setViewportSize(viewport);
    await expect(end).toBeVisible();
    await expect(score).toHaveCount(0);
    await expect(open).toHaveCount(0);
    await expect(page.getByRole("slider", { name: "Review position" })).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText(/Full board|Blind CPU trial|Trial opponent/);
  }
  await end.click();
  await page.getByTestId("achievements-continue").click();
  await page.getByTestId("match-result-replay").click();

  const panel = page.getByRole("complementary", { name: "Position evaluation" });
  await expect(panel).toContainText("Blue · Full board");
  await expect(panel.getByRole("rowheader")).toHaveCount(7);
  await expect(score).toHaveText(/^\+\d+$/);
  const opening = await score.innerText();
  const slider = page.getByRole("slider", { name: "Review position" });
  await expect(slider).toHaveValue("0");
  await page.getByRole("button", { name: /red vision/ }).click();
  await expect(panel).toContainText("Blue · Full board");
  await expect(score).toHaveText(opening);

  await slider.press("End");
  await expect(score).toHaveText("win");
  await expect(panel).not.toContainText("100000");
  await expect(page.getByTestId("review-turn-next")).toBeDisabled();
  await slider.press("ArrowLeft");
  await expect(score).toHaveText(opening);
  await expect(page.getByTestId("review-turn-prev")).toBeDisabled();
  await page.getByTestId("review-turn-next").click();
  await expect(score).toHaveText("win");
  await expect(slider).toHaveValue("1");

  for (const viewport of smallScreens) {
    await page.setViewportSize(viewport);
    await open.click();
    const dialog = page.getByRole("dialog", { name: "Position evaluation" });
    await expect(dialog).toBeVisible();
    await expect(slider).toBeEnabled();
    await slider.press("Home");
    await expect(score).toHaveText(opening);
    await dialog.getByRole("button", { name: "Close evaluation" }).click();
    await expect(dialog).toBeHidden();
    await page.getByTestId("review-turn-next").click();
    await expect(open).toHaveAccessibleName(/full board, win/);
  }
});

test("Review labels estimated balances in legacy replays with no mineral record", async ({ page }) => {
  await page.addInitScript(scfen => {
    const record = {
      id: "legacy", map: "eclipse", playerColor: "b", result: "draw",
      startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T00:00:10Z",
      scfens: [scfen], resolves: [],
    };
    localStorage.setItem("starchess_match_history", JSON.stringify({ games: [record] }));
  }, WIN);
  await page.goto("review/legacy");
  const panel = page.getByRole("complementary", { name: "Position evaluation" });
  await expect(panel).toContainText("Red · Full board");
  await expect(panel).toContainText("Banked minerals (estimated)");
  await expect(panel.getByRole("slider")).toBeDisabled();
  await expect(page.getByTestId("evaluation-score")).toHaveText(/^-\d+$/);
});
