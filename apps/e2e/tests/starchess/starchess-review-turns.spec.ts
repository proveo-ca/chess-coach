// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml, _spec/apps/starchess/replay-import.puml
import { expect, test } from "@playwright/test";

test("Review shows the final engine turn for each saved match", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("starchess_match_history", JSON.stringify({ games: [{
      id: "turn-count-chip-history",
      startedAt: "2026-12-07T00:00:00Z",
      endedAt: "2026-12-07T00:05:00Z",
      result: "win",
      map: "eclipse",
      playerColor: "w",
      opponent: "ml",
      opponentPlanCounts: { ml: 5, strategic: 2 },
      scfens: [
        "SCFEN|4k3/8/8/8/8/8/8/4K3|6|33|P|G:11:11|Q:w:;b:",
        "SCFEN|4k3/8/8/8/8/8/8/4K3|6|32|P|G:11:11|Q:w:;b:",
        "SCFEN|4k3/8/8/8/8/8/8/4K3|7|30|O|G:01:01|Q:w:;b:",
      ],
    }] }));
  });
  await page.goto("review?color=w&page=1");
  const tile = page.getByTestId("starchess-review-list").getByRole("listitem");
  await expect(tile).toContainText("7 turns");
  await expect(tile).toContainText("Adjutant (ML)");
  await expect(tile).toContainText("Strategic fallback on 2 turns");
});
