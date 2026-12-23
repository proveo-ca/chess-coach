// SPEC: _spec/ml-architecture-series.puml, _spec/apps/starchess/architecture/ml-adjutant.puml, _spec/ml-webgpu-policy.puml, _spec/ml-expanded-learning.puml
import { injectedCandidateRow, planKey } from "@chess-coach/contracts/plan";
import type { StarChessColor } from "@chess-coach/starchess-core/engine";
import { MIN_RUNNER_CONFIDENCE } from "./promotion-defense";
import { expandedPlans } from "./proposals";
import { encodeRankingInput, rankerForward, type RankerWeights } from "./ranker";
import type { Plan, SearchProposer } from "./search";

export const PROPOSAL_COUNT = 12;
export const SEARCH_SLOTS = 4;
export const ADAPTIVE_SEARCH = Object.freeze({
  minimum: SEARCH_SLOTS, maximum: 8, scorePrecision: 100, boundaryGap: 0.15,
  runnerConfidence: MIN_RUNNER_CONFIDENCE,
});

export function searchWidth(scores: readonly number[], urgent: boolean) {
  const { minimum, maximum, scorePrecision, boundaryGap } = ADAPTIVE_SEARCH;
  if (urgent) return maximum;
  if (scores.length < minimum) return minimum;
  const gap = scores[minimum - 2]! - scores[minimum - 1]!;
  return Math.round(gap * scorePrecision) <= boundaryGap * scorePrecision ? maximum : minimum;
}

export function encodePolicyPlans(plans: readonly Plan[], side: StarChessColor) {
  return plans.flatMap((plan, index) => {
    const candidate = injectedCandidateRow(plan, side);
    return candidate ? [{ ...candidate, plan, index }] : [];
  });
}

type Options = {
  expanded?: boolean;
  adaptive?: boolean;
  width?: typeof searchWidth;
  additions?: typeof expandedPlans;
  onPool?: (rows: ReturnType<typeof encodePolicyPlans>, strategicCount: number) => void;
};

export function preparePolicy(
  [snapshot, context, incumbent, strategic]: Parameters<SearchProposer>,
  options?: Options,
  onRanked?: (unscorableRows: number, changedOrder: boolean) => void,
) {
  const observation = context.observationJson;
  if (!observation) throw new Error("ML proposal requires a recipient observation");
  const first = incumbent[0];
  if (!first) return;
  const shortlist = strategic(PROPOSAL_COUNT);
  const rows = encodePolicyPlans(shortlist, context.side);
  const strategicCount = rows.length;
  if (options?.expanded) {
    const additions = (options.additions ?? expandedPlans)(snapshot, context, observation, shortlist);
    for (const row of encodePolicyPlans(additions, context.side)) {
      rows.push({ ...row, index: shortlist.length + row.index });
    }
  }
  options?.onPool?.(rows, strategicCount);
  const unscorable = shortlist.length - strategicCount;
  if (rows.length === 0) {
    onRanked?.(unscorable, false);
    return;
  }
  const input = encodeRankingInput(observation, rows.map(row => row.row));
  function choose(logits: number[], adaptive = options?.adaptive, width = options?.width ?? searchWidth) {
    if (logits.length !== rows.length) throw new Error("Invalid policy batch size");
    if (!logits.every(Number.isFinite)) throw new Error("Non-finite policy scores");
    const ranked = rows.map((row, index) => ({ ...row, score: logits[index]! }))
      .sort((left, right) => right.score - left.score || left.index - right.index);
    const candidates = [first];
    const chosen = new Set([planKey(first)]);
    const scores: number[] = [];
    if (adaptive) {
      for (const row of ranked) {
        if (!chosen.has(planKey(row.plan))) scores.push(row.score);
        if (scores.length === SEARCH_SLOTS) break;
      }
    }
    const slots = adaptive ? width(scores, snapshot.ccLives[context.side] === 1 ||
      !!context.runnerMemory?.ghosts.some(ghost => ghost.confidence >= ADAPTIVE_SEARCH.runnerConfidence)) : SEARCH_SLOTS;
    for (const plan of [...ranked.map(row => row.plan), ...incumbent]) {
      const key = planKey(plan);
      if (chosen.has(key)) continue;
      candidates.push(plan);
      chosen.add(key);
      if (candidates.length === slots) break;
    }
    onRanked?.(unscorable, candidates.map(planKey).join("\n") !== incumbent.map(planKey).join("\n"));
    return candidates;
  }
  return { input, choose };
}

export function createPolicyProposer(
  weights: RankerWeights,
  onRanked?: (unscorableRows: number, changedOrder: boolean) => void,
  options?: Options,
): SearchProposer {
  return (...args) => {
    const policy = preparePolicy(args, options, onRanked);
    return policy ? policy.choose(rankerForward(weights, policy.input).logits) : args[2];
  };
}
