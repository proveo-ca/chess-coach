// SPEC: _spec/ml-architecture-series.puml, _spec/apps/starchess/architecture/ml-adjutant.puml
import { injectedCandidateRow, planKey } from "@chess-coach/contracts/plan";
import type { StarChessColor } from "@chess-coach/starchess-core/engine";
import { expandedPlans } from "./proposals";
import { encodeRankingInput, rankerForward, type RankerWeights } from "./ranker";
import type { Plan, SearchProposer } from "./search";

export const PROPOSAL_COUNT = 12;
export const SEARCH_SLOTS = 4;

export function encodePolicyPlans(plans: readonly Plan[], side: StarChessColor) {
  return plans.flatMap((plan, index) => {
    const candidate = injectedCandidateRow(plan, side);
    return candidate ? [{ ...candidate, plan, index }] : [];
  });
}

export function createPolicyProposer(
  weights: RankerWeights,
  onRanked?: (unscorableRows: number, changedOrder: boolean) => void,
  options?: {
    expanded?: boolean;
    onPool?: (rows: ReturnType<typeof encodePolicyPlans>, strategicCount: number) => void;
  },
): SearchProposer {
  return (snapshot, context, incumbent, strategic) => {
    const observation = context.observationJson;
    if (!observation) throw new Error("ML proposal requires a recipient observation");
    const first = incumbent[0];
    if (!first) return incumbent;
    const shortlist = strategic(PROPOSAL_COUNT);
    const rows = encodePolicyPlans(shortlist, context.side);
    const strategicCount = rows.length;
    if (options?.expanded) {
      const additions = expandedPlans(snapshot, context, observation, shortlist);
      for (const row of encodePolicyPlans(additions, context.side)) {
        rows.push({ ...row, index: shortlist.length + row.index });
      }
    }
    options?.onPool?.(rows, strategicCount);
    const unscorable = shortlist.length - strategicCount;
    if (rows.length === 0) {
      onRanked?.(unscorable, false);
      return incumbent;
    }
    const { logits } = rankerForward(weights, encodeRankingInput(observation, rows.map(row => row.row)));
    if (!logits.every(Number.isFinite)) throw new Error("Non-finite policy scores");
    const ranked = rows.map((row, index) => ({ ...row, score: logits[index]! }))
      .sort((left, right) => right.score - left.score || left.index - right.index);
    const candidates = [first];
    const chosen = new Set([planKey(first)]);
    for (const plan of [...ranked.map(row => row.plan), ...incumbent]) {
      const key = planKey(plan);
      if (chosen.has(key)) continue;
      candidates.push(plan);
      chosen.add(key);
      if (candidates.length === SEARCH_SLOTS) break;
    }
    onRanked?.(unscorable, candidates.map(planKey).join("\n") !== incumbent.map(planKey).join("\n"));
    return candidates;
  };
}
