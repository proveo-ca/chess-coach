// SPEC: _spec/ml-tutorial-curriculum.puml
import { expect, test } from "bun:test";
import { emptyCCIntel, parseScFen } from "@chess-coach/starchess-core";
import { beginScTurn, mapToPlacement, placementToMap, type ScActionInput } from "@chess-coach/starchess-core/engine";
import { loadFrozenModel, planMl, type MlPlanningContext } from "../src";
import { resolvePlans } from "../src/search";

const model = loadFrozenModel();
const incumbent = { visibleMines: true, marineCapture: true, minePlacement: true } as const;
const shield = { ...incumbent, promotionShield: true };
const mine = { ...incumbent, runnerMines: true };
const redCCIntel = { ...emptyCCIntel("w"), dist: [{ square: "e2", p: 1 }] } as const;
const opening = {
  side: "b", ccIntel: redCCIntel, rng: () => 0.5,
} as const;

test("a remembered promotion threat admits a one-mineral back-rank shield", () => {
  const snapshot = parseScFen("SCFEN|3nk3/3pppP1/8/2pppp2/8/4P3/2PP1K2/8|6|33|P|G:11:11|B:5:2|Q:w:;b:");
  const context: MlPlanningContext = {
    ...opening, bank: { w: 5, b: 2 },
    runnerMemory: { turn: 6, ourUnits: [], ghosts: [{ seenAt: "g6", seenTurn: 6, possible: ["g7"], confidence: 1 }] },
  };
  const blocker = { timing: "B", kind: "deploy", color: "b", from: "e8", to: "f8", unit: "p" } as const;
  const plan = planMl(snapshot, context, model, shield);
  expect(plan).toContainEqual(blocker);
  expect(planMl(snapshot, context, model, incumbent)).not.toContainEqual(blocker);
  expect(planMl(snapshot, { ...context, bank: { ...context.bank, b: 0 } }, model, shield)).not.toContainEqual(blocker);

  const attacker = [
    { timing: "B", kind: "stimStep", color: "w", from: "g7", to: "g8", promotion: "q" },
    { timing: "C", kind: "classical", color: "w", from: "f2", to: "g2" },
  ] as const satisfies readonly ScActionInput[];
  const result = resolvePlans(snapshot, { ...context.bank }, { w: attacker, b: plan });
  expect(result).not.toBeNull();
  expect(beginScTurn(result!.settled).next.ccLives.b).toBe(3);
});

test("a mine-and-hop against a remembered runner pays off on the next advance", () => {
  const snapshot = parseScFen("SCFEN|4k3/2ppp1n1/8/3pppPP/8/4P3/2PP1K2/8|5|33|P|G:11:11|B:4:2|Q:w:;b:");
  const context: MlPlanningContext = {
    ...opening, bank: { w: 4, b: 2 },
    runnerMemory: { turn: 5, ourUnits: [], ghosts: [{ seenAt: "g4", seenTurn: 4, possible: ["g5"], confidence: 1 }] },
  };
  const drop = { timing: "B", kind: "spiderMine", from: "g7", color: "b" } as const;
  let offered = false;
  const tracked = {
    ...model,
    propose: ((parent, ctx, candidates, shortlist) => model.propose(parent, ctx, candidates, (limit) => {
      const plans = shortlist(limit);
      offered = plans.some((plan) => plan.some((action) => action.kind === "spiderMine" && action.from === "g7"));
      return plans;
    })) satisfies typeof model.propose,
  };
  const plan = planMl(snapshot, context, tracked, mine);
  expect(offered).toBe(true);
  expect(plan).toContainEqual(drop);
  const hop = plan.find((action) => action.kind === "classical" && action.from === "g7");
  expect(hop).toBeDefined();
  expect(planMl(snapshot, context, model, incumbent)).not.toContainEqual(drop);

  const dark = placementToMap(snapshot.placement);
  dark.delete("g5");
  expect(planMl({ ...snapshot, placement: mapToPlacement(dark) }, context, model, mine)).toEqual(plan);

  const first = [
    { timing: "B", kind: "stimStep", color: "w", from: "g5", to: "g6" },
    { timing: "C", kind: "classical", color: "w", from: "g6", to: "g7" },
  ] as const satisfies readonly ScActionInput[];
  const advance = [
    { timing: "B", kind: "stimStep", color: "w", from: "g6", to: "g7" },
    { timing: "C", kind: "classical", color: "w", from: "g7", to: "g8", promotion: "q" },
  ] as const satisfies readonly ScActionInput[];
  for (const { defense, hp } of [{ defense: plan, hp: 3 }, { defense: [hop!], hp: 2 }]) {
    const result = resolvePlans(snapshot, { ...context.bank }, { w: first, b: defense });
    expect(result).not.toBeNull();
    const next = resolvePlans(beginScTurn(result!.settled).next, result!.bank, { w: advance, b: [] });
    expect(next).not.toBeNull();
    expect(beginScTurn(next!.settled).next.ccLives.b).toBe(hp);
  }
});
