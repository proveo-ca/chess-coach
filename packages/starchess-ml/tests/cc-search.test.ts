// SPEC: _spec/ml-cc-tracking.puml
import { expect, test } from "bun:test";
import { emptyCCIntel, parseScFen } from "@chess-coach/starchess-core";
import { beginScTurn, findCC, placementToMap } from "@chess-coach/starchess-core/engine";
import { loadFrozenModel, planMl, TUTORIAL_PLANNING_PROFILE as profile } from "../src";
import { policyContext } from "../src/context";
import { ccNominees, checkingPlans } from "../src/cc-tactics";
import { hypotheses, replyScenarios, resolvePlans, scorePlan, select, type Plan } from "../src/search";
import { planWithWebPolicy } from "../src/webgpu";

const position = parseScFen("SCFEN|8/1k3p2/3b1P2/p2rp3/2B5/2N1K3/1pb2P2/3R1R2|27|11|P|G:33:33|B:3:12|Q:w:;b:|S:d5|M:w:g3;b:");
const ctx = {
  side: "w", bank: position.stored!, enemyCcLives: 1,
  ccIntel: { ...emptyCCIntel("b"), focus: "b7", dist: [{ square: "b7", p: 0.53 }, { square: "d7", p: 0.47 }] },
} as const;
const reply: Plan = [
  { timing: "B", kind: "deploy", from: "b7", to: "b6", unit: "b", color: "b" },
  { timing: "B", kind: "stimStep", from: "b2", to: "b1", promotion: "q", color: "b" },
  { timing: "B", kind: "stimStep", from: "a5", to: "a4", color: "b" },
];

test("a protected check survives the policy shortlist on both CPU and WebLLM paths", async () => {
  const model = loadFrozenModel();
  const input = policyContext(position, ctx);
  const chosen = planMl(position, ctx, model, profile);
  const web = await planWithWebPolicy(position, ctx, model, ({ actions }) => Promise.resolve(actions.map(() => 0)));
  expect(web.actions).toEqual(chosen);
  const result = select(position, input, model, profile);
  expect(result.comparisons).toBeGreaterThan(0);
  expect(chosen).toEqual(result.selected);
  const outcome = (w: Plan) => {
    const settled = resolvePlans(position, ctx.bank, { w, b: reply });
    expect(settled).not.toBeNull();
    return beginScTurn(settled!.settled).next.ccLives;
  };
  expect(outcome(result.baseline)).toEqual({ w: 0, b: 1 });
  expect(outcome(chosen)).toEqual({ w: 1, b: 0 });
  const checks = replyScenarios(position, ctx, profile);
  expect(checks.some(s => s.threat)).toBe(true);
  const nominees = ccNominees(checks, "w");
  expect(nominees).toHaveLength(2);
  expect(nominees[0]!.at(-1)!.to).not.toEqual(nominees[1]!.at(-1)!.to);
  const mutual: Plan = [{ kind: "classical", timing: "C", from: "c4", to: "d5", color: "w" }];
  const fixed = [{ parent: position, bank: ctx.bank, weight: 1, replies: [reply] }];
  expect(scorePlan(result.baseline, "w", fixed)).toBe(-100);
  expect(scorePlan(mutual, "w", fixed)).toBe(0);
  expect(scorePlan(chosen, "w", fixed)).toBe(100);
});

test("an existing ray remains a lethal threat even on a pass", () => {
  const parent = parseScFen("SCFEN|8/1k6/1b6/8/8/4K3/2b5/8|27|11|P|G:33:33|B:3:4|Q:w:;b:");
  expect(checkingPlans({ parent, bank: parent.stored!, weight: 1 }, "b"))
    .toContainEqual({ from: "b6", plan: [] });
});

test("hidden location, enemy bank and unobserved HP cannot select a different response", () => {
  const twin = { ...position, placement: position.placement.replace("1k3p2", "3k1p2"), ccLives: { w: 1, b: 3 } };
  const changed = { ...ctx, bank: { w: 3, b: 0 } };
  expect(replyScenarios(twin, changed, profile)).toEqual(replyScenarios(position, ctx, profile));
  expect(planMl(twin, changed, loadFrozenModel(), profile)).toEqual(planMl(position, ctx, loadFrozenModel(), profile));
  const noHistory = { side: ctx.side, bank: ctx.bank, ccIntel: { ...emptyCCIntel("b"), dist: [], focus: "d6" as const } };
  const rebuilt = hypotheses(position, noHistory, profile);
  expect(rebuilt.length).toBeGreaterThan(0);
  for (const { parent } of rebuilt) {
    expect(parent.ccLives.b).toBe(3);
    expect(findCC(placementToMap(parent.placement), "b")).not.toBe("d6");
  }
});
