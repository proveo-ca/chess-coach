// SPEC: _spec/ml-architecture-series.puml
import { expect, test } from "bun:test";
import { planKey } from "@chess-coach/contracts/plan";
import { applyCandidate, parseScFen } from "@chess-coach/starchess-core";
import { UNIT_COST, type ScFenSnapshot, type StarChessColor } from "@chess-coach/starchess-core/engine";
import { observeMlParent, TUTORIAL_PLANNING_PROFILE } from "../src";
import artifact from "../src/frozen-model.json";
import { decodeFrozenWeights } from "../src/model";
import { createPolicyProposer, encodePolicyPlans, PROPOSAL_COUNT, SEARCH_SLOTS } from "../src/policy";
import { EXPANDED_PROPOSAL_COUNT } from "../src/proposals";
import { resolvePlans, select } from "../src/search";

const weights = decodeFrozenWeights(artifact);
const opening = parseScFen("SCFEN|4k3/2pppp2/8/8/8/8/2PPPP2/4K3|0|33|P|G:11:11|B:3:3|Q:w:;b:");

function inspect(snapshot: ScFenSnapshot, side: StarChessColor, expanded: boolean) {
  const context = { side, bank: snapshot.stored! };
  let rows: ReturnType<typeof encodePolicyPlans> = [];
  let original = 0;
  let proposed: readonly string[] = [];
  const proposer = createPolicyProposer(weights, undefined, {
    expanded,
    onPool(pool, count) {
      rows = pool;
      original = count;
    },
  });
  const parent = { ...context, observationJson: observeMlParent(snapshot, context) };
  const result = select(snapshot, parent, {
    propose(...args) {
      const choices = proposer(...args);
      proposed = choices.map(planKey);
      return choices;
    },
  }, TUTORIAL_PLANNING_PROFILE);
  return { original, rows, proposed, baseline: planKey(result.baseline) };
}

test("expanded proposals keep the strategic prefix, incumbent, four search slots and engine admission for both seats", () => {
  for (const side of ["w", "b"] as const) {
    const standard = inspect(opening, side, false);
    const wide = inspect(opening, side, true);
    expect(standard.rows).toHaveLength(PROPOSAL_COUNT);
    expect(wide.original).toBe(standard.rows.length);
    expect(wide.rows.slice(0, wide.original)).toEqual(standard.rows);
    expect(wide.rows).toHaveLength(EXPANDED_PROPOSAL_COUNT);
    expect(new Set(wide.rows.map(row => row.key)).size).toBe(wide.rows.length);
    expect(wide.proposed[0]).toBe(standard.baseline);
    expect(wide.proposed).toHaveLength(SEARCH_SLOTS);
    expect(wide.rows.every(({ actions }) => {
      if (actions.some(action => action.kind === "deploy" && UNIT_COST[action.unit] > opening.stored![side])) return false;
      return !!applyCandidate(opening, { actions: [...actions], score: 0 }, side);
    })).toBe(true);
    const extra = wide.rows.slice(wide.original);
    expect(extra.some(({ actions: [first, second] }) =>
      first?.timing === "C" && second?.kind === "deploy" && second.timing === "F")).toBe(true);
    for (const kind of ["stimStep", "deploy"]) {
      expect(extra.some(({ actions: [first, second] }) =>
        first?.kind === kind && first.timing === "B" && "to" in first &&
        second?.timing === "C" && second.from === first.to)).toBe(true);
    }
  }
});

test("the recipient expansion ignores hidden occupancy and dark mines", () => {
  const clear = parseScFen("SCFEN|k7/8/8/8/8/8/8/Q3K3|22|33|P|G:33:33|B:0:0|Q:w:;b:");
  const hidden = { ...clear, placement: "k7/8/7p/8/8/8/8/Q3K3", mines: [{ color: "b", at: "g6" }] } as const;
  function extras(snapshot: ScFenSnapshot) {
    const { rows, original } = inspect(snapshot, "w", true);
    return rows.slice(original).map(row => row.key);
  }
  const original = extras(clear);
  expect(original.length).toBeGreaterThan(0);
  expect(extras(hidden)).toEqual(original);
});

test("expansion respects the side's gas and mineral bank", () => {
  const empty = { ...opening, stored: { w: 0, b: 3 }, gas: { w: 0, b: 1 } };
  const { rows, original } = inspect(empty, "w", true);
  expect(rows.length).toBeGreaterThan(original);
  expect(rows.every(row => row.actions.every(action => action.kind === "classical"))).toBe(true);
});

test("gas and classical moves that reach the last rank always resolve with a promotion", () => {
  const snapshot = parseScFen("SCFEN|4k3/8/2P5/8/8/8/8/4K3|31|33|P|G:33:33|B:0:0|Q:w:;b:");
  const { rows, original } = inspect(snapshot, "w", true);
  const advances = rows.slice(original).filter(({ plan }) =>
    plan.some(action => action.kind === "stimStep" && action.timing === "B" && action.from === "c6")
    && plan.some(action => action.timing === "C" && (action.from === "c6" || action.from === "c7")));
  expect(advances.some(({ plan }) => plan.some(action => action.timing === "C" && action.to === "c8" && action.promotion))).toBe(true);
  for (const { plan } of advances) {
    expect(resolvePlans(snapshot, snapshot.stored!, { w: plan, b: [] })).not.toBeNull();
  }
});
