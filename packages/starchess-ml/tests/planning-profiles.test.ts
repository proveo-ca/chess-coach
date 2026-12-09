// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml, _spec/ml-tutorial-curriculum.puml
import { expect, test } from "bun:test";
import { emptyCCIntel, parseScFen } from "@chess-coach/starchess-core";
import { placementToMap } from "@chess-coach/starchess-core/engine";
import { loadFrozenModel, observeMlParent, planMl, TUTORIAL_PLANNING_PROFILE, type MlPlanningContext } from "../src";
import { replyScenarios, resolvePlans, strategicShortlist } from "../src/search";

const context: MlPlanningContext = { side: "w", bank: { w: 4, b: 4 } };
const model = loadFrozenModel();
const profile = TUTORIAL_PLANNING_PROFILE;

test("a dark mine leaves both Tactical Jump nominations and the chosen plan unchanged", () => {
  const clear = parseScFen("SCFEN|k7/8/8/8/8/8/8/Q3K3|22|33|P|G:33:33|Q:w:;b:");
  const mined = { ...clear, mines: [{ color: "b", at: "h6" }] } as const;
  const includesJump = (snapshot: typeof clear) => strategicShortlist(snapshot, context, Infinity).some(
    (plan) => plan.some((action) => action.kind === "tacticalJump" && action.to === "h6"),
  );
  expect(includesJump(clear)).toBe(true);
  expect(includesJump(mined)).toBe(false);
  expect(strategicShortlist(mined, context, Infinity, profile)).toEqual(strategicShortlist(clear, context, Infinity, profile));
  expect(replyScenarios(mined, context, profile)).toEqual(replyScenarios(clear, context, profile));
  expect(planMl(mined, context, model, profile)).toEqual(planMl(clear, context, model, profile));
});

test("a safe deployment remains available when the Marine advance crosses a known mine", () => {
  const snapshot = parseScFen("SCFEN|k7/8/8/8/8/8/4P3/4K3|14|33|P|G:22:22|M:w:;b:e3|Q:w:;b:");
  const observationJson = observeMlParent(snapshot, context);
  const visibility = { visibleMines: true } as const;
  const openContext = { ...context, observationJson };
  const noForecast = { ...openContext, ccIntel: { ...emptyCCIntel("b"), dist: [] } };
  expect(replyScenarios(snapshot, noForecast, visibility)).toHaveLength(0);

  for (const testContext of [openContext, noForecast]) {
    const plan = planMl(snapshot, testContext, model, visibility);
    expect(plan.some((action) => action.kind === "deploy")).toBe(true);
    const result = resolvePlans(snapshot, { ...context.bank }, { w: plan, b: [] });
    expect(result && placementToMap(result.settled.placement).get("e2")).toEqual({ color: "w", type: "p" });
  }
});

test("mine placement rewards a visible Tank approach lane", () => {
  const base = parseScFen("SCFEN|1k6/8/r7/8/8/N3R3/8/4K3|14|33|P|G:22:22|S:e3|Q:w:;b:");
  const clear = { ...base, placement: "1k6/8/8/8/8/N3R3/8/4K3" };
  const plan = planMl(base, context, model, profile);
  expect(plan).toContainEqual({ timing: "B", kind: "spiderMine", from: "a3", color: "w" });
  expect(planMl(clear, context, model, profile).some((action) => action.kind === "spiderMine")).toBe(false);
});
