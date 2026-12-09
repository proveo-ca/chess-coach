// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml
import { expect, test } from "@playwright/test";

test("New Game plays an ML worker turn and resumes against ML", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("starchess_tutorial_cleared", "true"));
  await page.goto("./");
  await page.getByText("Single Player", { exact: true }).click();
  await page.getByTestId("new-game-opponent").selectOption("ml");
  await page.getByTestId("new-game-start").click();
  await expect(page).toHaveURL(/opponent=ml/);

  const layout = page.getByTestId("starchess-play-layout");
  await expect(layout).toHaveAttribute("data-opponent-ready", "true", { timeout: 8_000 });
  await page.getByTestId("turn-end").click();
  await expect(layout).toHaveAttribute("data-opponent-plan", "ml");
  await expect(layout).toHaveAttribute("data-opponent-ready", "true", { timeout: 10_000 });
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem("starchess_match_session") ?? "null"));
  expect(before?.opponent).toBe("ml");
  expect(before?.opponentPlanCounts).toEqual({ ml: 1, strategic: 0 });
  expect(before?.mlHistory?.packed.count).toBeGreaterThan(0);

  await page.reload();
  await expect(layout).toHaveAttribute("data-opponent-ready", "true", { timeout: 8_000 });
  const after = await page.evaluate(() => JSON.parse(localStorage.getItem("starchess_match_session") ?? "null"));
  expect(after?.id).toBe(before?.id);
  expect(after?.opponent).toBe("ml");
  expect(after?.mlHistory?.packed.count).toBe(before?.mlHistory?.packed.count);
  await page.getByTestId("turn-end").click();
  await expect(layout).toHaveAttribute("data-opponent-plan", "ml");
  await expect.poll(() => page.evaluate(() =>
    JSON.parse(localStorage.getItem("starchess_match_session") ?? "null")?.opponentPlanCounts,
  )).toEqual({ ml: 2, strategic: 0 });
});

test("a completed ML match keeps its opponent and turn total in Review", async ({ page }) => {
  const scfen = "SCFEN|4k3/8/8/8/8/8/8/4K3|44|32|P|G:33:33|B:3:3|Q:w:;b:";
  await page.goto(`single?opponent=ml&scfen=${encodeURIComponent(scfen)}`);
  const layout = page.getByTestId("starchess-play-layout");
  await expect(layout).toHaveAttribute("data-opponent-ready", "true", { timeout: 8_000 });
  await page.getByTestId("turn-end").click();
  await expect.poll(() => page.evaluate(() => {
    const history = JSON.parse(localStorage.getItem("starchess_match_history") ?? "{}");
    return history.games?.[0]?.opponent;
  }), { timeout: 20_000 }).toBe("ml");

  await page.goto("review?color=w&page=1");
  const game = page.getByTestId("starchess-review-list").getByRole("listitem");
  await expect(game).toContainText("45 turns");
  await game.click();
  await expect(page.getByTestId("starchess-review-detail")).toBeVisible();
  await expect(page.getByText(/Adjutant \(ML\)/).first()).toBeVisible();
});

test("the ML worker uses gas to capture a threat to its 1-HP Command Center", async ({ page }) => {
  const scfen = "SCFEN|7k/4pp1p/8/4N3/8/8/8/K7|1|31|P|G:11:11|Q:w:C=e5f7;b:";
  await page.goto(`single?team=w&opponent=ml&scfen=${encodeURIComponent(scfen)}`);
  const layout = page.getByTestId("starchess-play-layout");
  await expect(layout).toHaveAttribute("data-opponent-ready", "true", { timeout: 8_000 });
  await page.getByTestId("turn-end").click();
  await expect(layout).toHaveAttribute("data-opponent-plan", "ml");
  await expect.poll(() => page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem("starchess_match_session") ?? "null");
    return saved?.scfen.split("|").slice(1, 4);
  }), { timeout: 10_000 }).toEqual(["7k/4p2p/8/4p3/8/8/8/K7", "2", "31"]);
});

test("the ML worker shields its Command Center from a Marine promotion", async ({ page }) => {
  const scfen = "SCFEN|3nk3/3pppP1/8/2ppppb1/8/4P3/2PP1K2/8|6|33|P|G:01:11|B:5:2|Q:w:B=stimStep:g7:g8:q;b:";
  await page.goto(`single?team=w&opponent=ml&scfen=${encodeURIComponent(scfen)}`);
  const layout = page.getByTestId("starchess-play-layout");
  await expect(layout).toHaveAttribute("data-opponent-ready", "true", { timeout: 8_000 });
  await page.getByTestId("turn-end").click();
  await expect(layout).toHaveAttribute("data-opponent-plan", "ml");
  await expect.poll(() => page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem("starchess_match_session") ?? "null");
    if (!saved) return null;
    const [, placement, turn, lives] = saved.scfen.split("|");
    return [placement.split("/")[0], turn, lives];
  }), { timeout: 10_000 }).toEqual(["3nkpQ1", "7", "33"]);
});
