// SPEC: _spec/apps/starchess/timeline/cue-projection.puml, _spec/apps/starchess/architecture/board-entities.puml, _spec/apps/starchess/timeline/cue-playback.puml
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

const fireVolley = async (page: Page, seed: string, impactMs: number) => {
  await gotoScfen(page, seed);
  await page.getByTestId("turn-end").click();
  const rounds = await page.locator('[data-part="projectile"]').first().evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[data-part="projectile"]')].map(round => {
      const animation = round.getAnimations()[0]!;
      const timing = animation.effect!.getComputedTiming();
      const delay = Number(timing.delay);
      const style = getComputedStyle(round);
      animation.currentTime = delay / 2;
      const before = Number(style.opacity);
      animation.currentTime = delay + Number(timing.duration) / 2;
      return {
        weapon: round.dataset.weapon, barrel: round.dataset.barrel, height: parseFloat(style.height),
        before, flying: Number(style.opacity), easing: style.animationTimingFunction, delay, endTime: Number(timing.endTime),
      };
    }), undefined, { timeout: 8_000 });
  for (const round of rounds) {
    expect(round.delay).toBeGreaterThan(0);
    expect(round.before).toBe(0);
    expect(round.flying).toBeGreaterThan(0);
    expect(round.easing).toBe("linear");
  }
  for (const weapon of new Set(rounds.map(r => r.weapon))) {
    expect(Math.max(...rounds.filter(r => r.weapon === weapon).map(r => r.endTime))).toBeCloseTo(impactMs);
  }
  return rounds;
};

test("the rifle burst and twin Tank shells land together in a mixed attack wave", async ({ page }) => {
  const rounds = await fireVolley(page, "SCFEN|k7/8/8/8/3p4/5p2/3RP3/4K3|23|33|P|G:33:33|B:8:8|Q:w:C=d2d4;b:C=f3e2", 250);
  const bullets = rounds.filter(r => r.weapon === "marineRifle");
  const shells = rounds.filter(r => r.weapon === "tankBattery");
  expect(bullets).toHaveLength(3);
  expect(shells.map(r => r.barrel).sort()).toEqual(["0", "1"]);
  expect(shells[0]!.height).toBeGreaterThan(bullets[0]!.height);
});

test("a Mecha fires six rounds from each gatling", async ({ page }) => {
  const rounds = await fireVolley(page, "SCFEN|k7/8/8/8/5p2/8/3B4/4K3|23|33|P|G:33:33|B:8:8|Q:w:C=d2f4;b:C=a8b8", 250);
  expect(rounds).toHaveLength(12);
  for (const barrel of ["0", "1"]) {
    expect(rounds.filter(r => r.weapon === "mechaGatlings" && r.barrel === barrel)).toHaveLength(6);
  }
});

test("a solo mobile Tank lands both shells at its own impact time", async ({ page }) => {
  const rounds = await fireVolley(page, "SCFEN|k7/8/8/8/3p4/8/3R4/4K3|23|33|P|G:33:33|B:8:8|Q:w:C=d2d4;b:C=a8b8", 220);
  expect(rounds).toHaveLength(2);
  for (const shell of rounds) expect(shell.endTime).toBeCloseTo(220);
});

test("a Tank discovering a Hoverbike in fog flashes as it fires and buries the target after the volley", async ({ page }) => {
  await gotoScfen(page, "SCFEN|k7/8/8/4n3/8/8/8/4RK2|23|33|P|G:33:33|B:8:8|Q:w:C=e1e5;b:C=a8b8");
  await page.getByTestId("turn-end").click();
  const flight = await page.waitForFunction(() => {
    const shells = [...document.querySelectorAll('[data-weapon="tankBattery"]')];
    if (shells.length !== 2 || shells.some(r => Number(getComputedStyle(r).opacity) === 0)) return;
    const flash = document.querySelector('[data-attack-anim="tankBattery"] [data-part="cannon-flash"]')!;
    return {
      flash: Number(getComputedStyle(flash).opacity),
      landing: shells.map(r => r.getAnimations()[0]!.effect!.getComputedTiming().endTime),
      dying: !!document.querySelector('[data-death-phase][data-square="e5"]'),
    };
  }, undefined, { timeout: 5_000 });
  const seen = await flight.jsonValue();
  expect(seen!.flash).toBeGreaterThan(0.8);
  expect(seen!.dying).toBe(false);
  for (const landing of seen!.landing) expect(landing).toBeCloseTo(1000);
  await expect(page.locator('[data-death-phase][data-square="e5"]')).toHaveCount(1);
  await expect(page.locator('[data-part="projectile"]')).toHaveCount(0);
});

test("the Vermeer crossing destroys both sliders on g7 without firing a weapon", async ({ page }) => {
  await gotoScfen(page, "SCFEN|3nkb2/3p4/4p1R1/3pP3/3P4/2P5/5P2/5K2|8|33|P|G:00:11|B:4:1|Q:w:C=g6g8,F=siegeMode:g6;b:B=deploy:e8:e7:p,C=f8h6|U:e8f1");
  await page.getByTestId("turn-end").click();
  await expect(page.locator('[data-death-phase][data-square="g7"]')).toHaveCount(2);
  await expect(page.locator('[data-part="projectile"], [data-attack-anim]')).toHaveCount(0);
});

test("Review lands Blue's Tank mobile on h8 and sieges once after the capture", async ({ page }) => {
  const start = parseScFen("SCFEN|4k2r/B1Bnp3/5P2/3b4/3R1BP1/7R/2P1PPK1/8|24|11|P|G:00:33|B:7:5|Q:w:C=h3h8,F=siegeMode:h3,F=deploy:g2:h2:p,F=stimStep:f2:f3;b:B=deploy:e8:f7:r,C=d7e5|U:d4e8g2h3|S:d4h8|M:w:;b:g5");
  const result = endScTurn(start, { skipTurnStartChecks: true });
  const record = {
    id: "vermeer-siege", playerColor: "w", map: "vermeer", result: "win",
    startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T00:00:10Z",
    scfens: [formatScFen({ ...start, queue: { actions: [] } }), formatScFen(result.next)],
    resolves: [result],
  };
  await page.evaluate(game => localStorage.setItem("starchess_match_history", JSON.stringify({ games: [game] })), record);
  await page.goto("review/vermeer-siege");
  const tank = (at: string) => page.locator(`[data-board-grid] [data-square="${at}"] [data-tank-mode]`);
  await expect(tank("h3")).toHaveAttribute("data-tank-mode", "tank");
  await expect(tank("h8")).toHaveAttribute("data-tank-mode", "siege");
  const trace = await page.evaluateHandle(() => {
    const modes: string[] = [];
    const sample = () => {
      const mode = document.querySelector('[data-board-grid] [data-square="h8"] [data-tank-mode]')?.getAttribute("data-tank-mode");
      const death = document.querySelector('[data-death-phase][data-square="h8"]');
      const gas = document.querySelector('[data-gas-drop-id][data-square="h8"]');
      const state = death ? "death" : gas ? `F:${mode}` : mode;
      if (state && state !== modes.at(-1)) modes.push(state);
    };
    const observer = new MutationObserver(sample);
    observer.observe(document.body, { subtree: true, childList: true, attributeFilter: ["data-tank-mode"] });
    sample();
    return { observer, modes };
  });
  await page.getByTestId("review-turn-next").click();
  await expect(page.getByRole("slider", { name: "Review position" })).toHaveValue("1", { timeout: 15_000 });
  expect(await trace.evaluate(({ observer, modes }) => {
    observer.disconnect();
    return modes;
  })).toEqual(["siege", "death", "F:tank", "tank", "siege"]);
  await expect(tank("h8")).toHaveAttribute("data-tank-mode", "siege");
  await expect(tank("d4")).toHaveAttribute("data-tank-mode", "siege");
  await expect(tank("h3")).toHaveCount(0);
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
