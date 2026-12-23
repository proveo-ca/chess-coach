// SPEC: _spec/ml-architecture-series.puml, _spec/apps/starchess/architecture/ml-adjutant.puml, _spec/ml-challenger.puml, _spec/ml-webgpu-policy.puml, _spec/ml-expanded-learning.puml, _spec/ml-cc-tracking.puml
import { planKey } from "@chess-coach/contracts/plan";
import {
  applyCandidate,
  emptyCCIntel,
  strategicCandidates,
  type StrategicAdjutantContext,
} from "@chess-coach/starchess-core";
import {
  addScAction,
  AddScActionError,
  applyStoredIncome,
  beginScTurn,
  CC_MAX_LIVES,
  endScTurn,
  getSideVision,
  mapToPlacement,
  marineSingleTarget,
  placementToMap,
  scOutcome,
  specialGasCost,
  UNIT_COST,
  type ScActionInput,
  type ScFenSnapshot,
  type Square,
  type StarChessColor,
} from "@chess-coach/starchess-core/engine";
import { checkingPlans, ccNominees } from "./cc-tactics";
import { recoverMlCc } from "./cc-tracking";
import type { MlPlanningContext } from "./context";
import { ADAPTIVE_SEARCH } from "./policy";
import { MIN_RUNNER_CONFIDENCE, nominatePromotionDefense } from "./promotion-defense";
import { plantedMineValue, tacticalNominee, visibleMineFallback, visibleMineParent, type MlPlanningProfile } from "./tactics";
import { VALUE_LIMITS } from "./value";

type Side = StarChessColor;
type Bank = Record<Side, number>;
export type Plan = readonly ScActionInput[];
export type Hypothesis = { parent: ScFenSnapshot; bank: Bank; weight: number };
export type ReplyScenario = Hypothesis & { replies: readonly Plan[]; threat?: Square };

export type SearchProposer = (
  snapshot: ScFenSnapshot,
  ctx: MlPlanningContext,
  incumbent: readonly Plan[],
  strategic: (limit: number) => Plan[],
) => readonly Plan[];
export type SearchEvaluator = (snapshot: ScFenSnapshot, bank: Bank, side: Side, heuristic: number) => number;
export type SearchHooks = {
  adaptive?: boolean;
  predict?: (parent: ScFenSnapshot, side: Side, bank: Bank) => Plan;
  propose?: SearchProposer;
  evaluate?: SearchEvaluator;
  onScored?: (plan: Plan) => void;
};

export const LIMITS = {
  ownPlans: 4,
  enemyPlans: 2,
  ccHypotheses: 2,
  assumedEnemyBank: 4,
  minimumGhostConfidence: MIN_RUNNER_CONFIDENCE,
};
const SIDES: readonly Side[] = ["w", "b"];
const other = (side: Side): Side => side === "w" ? "b" : "w";

export function strategicOptions(ctx: MlPlanningContext): StrategicAdjutantContext {
  return {
    color: ctx.side,
    storedFor: (side) => ctx.bank[side],
    kvs: ctx.kvs,
    ccIntel: ctx.ccIntel,
    runnerMemory: ctx.runnerMemory,
    attackerMemory: ctx.attackerMemory,
    rng: ctx.rng ?? (() => 0.5),
  };
}

export function shortlist(
  snapshot: ScFenSnapshot,
  context: StrategicAdjutantContext,
  limit: number,
): Plan[] {
  const built = strategicCandidates(snapshot, context);
  const plans: Plan[] = [];
  const seen = new Set<string>();
  if (!built) return plans;
  for (const candidate of built.candidates) {
    const key = planKey(candidate.actions);
    if (seen.has(key) || !applyCandidate(snapshot, candidate, built.us)) continue;
    seen.add(key);
    plans.push(candidate.actions);
    if (plans.length === limit) break;
  }
  return plans;
}

export function strategicShortlist(snapshot: ScFenSnapshot, ctx: MlPlanningContext, limit: number, profile?: MlPlanningProfile): Plan[] {
  return shortlist(profile?.visibleMines ? visibleMineParent(snapshot, ctx.side) : snapshot, strategicOptions(ctx), limit);
}

export function hypotheses(snapshot: ScFenSnapshot, ctx: MlPlanningContext, profile?: MlPlanningProfile): Hypothesis[] {
  const side = ctx.side;
  const enemy = other(side);
  const liveBoard = placementToMap(snapshot.placement);
  const ownMines = (snapshot.mines ?? []).filter((mine) => mine.color === side);
  const siegedTanks = (snapshot.siegedTanks ?? []).filter((at) => liveBoard.get(at)?.color === side);
  const known = new Set(siegedTanks);
  const vision = getSideVision(liveBoard, side, {
    mines: ownMines,
    tankModeFor: (at) => known.has(at) ? "siege" : "tank",
  });
  const mines = profile?.visibleMines
    ? (snapshot.mines ?? []).filter((mine) => mine.color === side || vision.litSquares.has(mine.at))
    : ownMines;
  const board = new Map([...liveBoard].filter(([at, piece]) =>
    piece.color === side || vision.litSquares.has(at) || vision.revealedPieces.has(at)));
  const openFog = (at: Parameters<typeof board.has>[0]) =>
    !board.has(at) && !vision.litSquares.has(at);
  const visibleCC = [...board].find(([, piece]) => piece.color === enemy && piece.type === "k")?.[0];
  const intel = ctx.ccIntel ?? emptyCCIntel(enemy);
  const remaining = intel.dist.filter(({ square, p }) => p > 0 && Number.isFinite(p) && openFog(square));
  const guesses = visibleCC
    ? [{ square: visibleCC, p: 1 }]
    : (remaining.length ? remaining : [...recoverMlCc(snapshot, side, intel).dist])
      .sort((left, right) => right.p - left.p || left.square.localeCompare(right.square))
      .slice(0, LIMITS.ccHypotheses);
  const bank = { w: LIMITS.assumedEnemyBank, b: LIMITS.assumedEnemyBank, [side]: ctx.bank[side] };
  const probability = guesses.reduce((total, guess) => total + guess.p, 0);
  return guesses.map(({ square, p }) => {
    const imagined = new Map(board);
    imagined.set(square, { color: enemy, type: "k" });
    for (const ghost of ctx.runnerMemory?.ghosts ?? []) {
      if (ghost.confidence < LIMITS.minimumGhostConfidence) continue;
      const at = ghost.possible.find((possible) => openFog(possible) && !imagined.has(possible));
      if (at) imagined.set(at, { color: enemy, type: "p" });
    }
    return {
      weight: p / probability,
      bank,
      parent: {
        placement: mapToPlacement(imagined),
        phase: "P",
        turn: snapshot.turn,
        ccLives: { w: ctx.enemyCcLives ?? CC_MAX_LIVES, b: ctx.enemyCcLives ?? CC_MAX_LIVES, [side]: snapshot.ccLives[side] },
        gas: { w: snapshot.gasIncome[side], b: snapshot.gasIncome[side], [side]: snapshot.gas[side] },
        gasIncome: { w: snapshot.gasIncome[side], b: snapshot.gasIncome[side] },
        stored: bank,
        queue: { actions: [] },
        mines,
        siegedTanks,
      },
    };
  });
}

export function replyScenarios(snapshot: ScFenSnapshot, context: MlPlanningContext, profile?: MlPlanningProfile,
  predict?: SearchHooks["predict"]): ReplyScenario[] {
  const enemy = other(context.side);
  return hypotheses(snapshot, context, profile).map((hypothesis) => {
    const parent = profile?.visibleMines ? visibleMineParent(hypothesis.parent, enemy) : hypothesis.parent;
    const ranked = shortlist(parent, {
      color: enemy,
      storedFor: (side) => hypothesis.bank[side],
      rng: () => 0.5,
    }, LIMITS.enemyPlans);
    if (hypothesis.parent.ccLives[context.side] === 1) {
      for (const { plan, from } of checkingPlans(hypothesis, enemy)) {
        const pair = enemy === "w" ? { w: plan, b: [] } : { w: [], b: plan };
        const result = resolvePlans(hypothesis.parent, hypothesis.bank, pair);
        if (!result || openResolved(result.settled).ccLives[context.side] !== 0) continue;
        const replies = ranked.some(reply => planKey(reply) === planKey(plan))
          ? ranked : [...ranked.slice(0, LIMITS.enemyPlans - 1), plan];
        return { ...hypothesis, replies, threat: from };
      }
    }
    if (predict) {
      const plan = predict(parent, enemy, hypothesis.bank);
      if (plan.every(a => a.color === enemy) && (!ranked.length || planKey(plan) !== planKey(ranked[0]!)) &&
          applyCandidate(parent, { actions: [...plan], score: 0 }, enemy)) {
        return { ...hypothesis, replies: [...ranked.slice(0, 1), plan] };
      }
    }
    return { ...hypothesis, replies: ranked.length ? ranked : [[]] };
  });
}

export function value(snapshot: ScFenSnapshot, bank: Bank, side: Side): number {
  const outcome = scOutcome(snapshot);
  if (outcome) return outcome.draw ? 0 : outcome.winner === side ? 100 : -100;
  const enemy = other(side);
  let score = 12 * (snapshot.ccLives[side] - snapshot.ccLives[enemy]) + 0.8 * (bank[side] - bank[enemy]);
  for (const [square, piece] of placementToMap(snapshot.placement)) {
    if (piece.type === "k") continue;
    const sign = piece.color === side ? 1 : -1;
    const rank = Number(square[1]);
    const progress = piece.color === "w" ? rank - 1 : 8 - rank;
    score += sign * (UNIT_COST[piece.type] + (piece.type === "p" ? 0.15 * progress : 0));
  }
  return score;
}

export function resolvePlans(parent: ScFenSnapshot, bank: Bank, plans: Record<Side, Plan>) {
  let queued = parent;
  const spent = { w: 0, b: 0 };
  try {
    for (const color of SIDES) {
      for (const action of plans[color]) {
        if (action.kind === "deploy") spent[color] += UNIT_COST[action.unit!];
        if (spent[color] > bank[color]) return null;
        queued = addScAction({ snapshot: queued, action }).snapshot;
      }
    }
  } catch (error) {
    if (error instanceof AddScActionError) return null;
    throw error;
  }
  const settled = endScTurn(queued, { skipTurnStartChecks: true }).next;
  const nextBank = applyStoredIncome({ w: bank.w - spent.w, b: bank.b - spent.b }, settled.turn);
  return { settled, bank: nextBank };
}

function openResolved(snapshot: ScFenSnapshot): ScFenSnapshot {
  return scOutcome(snapshot) ? snapshot : beginScTurn(snapshot).next;
}

function positionScore(snapshot: ScFenSnapshot, bank: Bank, side: Side, evaluate?: SearchEvaluator): number {
  const heuristic = value(snapshot, bank, side);
  return evaluate && !scOutcome(snapshot) ? evaluate(snapshot, bank, side, heuristic) : heuristic;
}

function runnerAdvance(snapshot: ScFenSnapshot, bank: Bank, side: Side, at: Square) {
  const enemy = other(side);
  const from = marineSingleTarget(at, side);
  if (!from) return null;
  const board = placementToMap(snapshot.placement);
  const runner = board.get(from);
  if (runner?.type !== "p" || runner.color !== enemy || board.has(at)) return null;

  const next = marineSingleTarget(at, enemy);
  const gas = snapshot.gas[enemy] >= specialGasCost("stimStep");
  const path: ScActionInput[] = [];
  if (gas) {
    path.push({ timing: "B", kind: "stimStep", from, to: at, color: enemy, ...(next ? {} : { promotion: "q" }) });
    if (next && !board.has(next)) {
      path.push({ timing: "C", kind: "classical", from: at, to: next, color: enemy,
        ...(marineSingleTarget(next, enemy) ? {} : { promotion: "q" }) });
    }
  } else {
    path.push({ timing: "C", kind: "classical", from, to: at, color: enemy, ...(next ? {} : { promotion: "q" }) });
  }
  const advance = (plan: Plan) => resolvePlans(snapshot, bank, side === "w" ? { w: [], b: plan } : { w: plan, b: [] });
  return advance(path) ?? (path.length === 2 ? advance(path.slice(0, 1)) : null);
}

export function scorePlan(
  plan: Plan,
  side: Side,
  scenarios: readonly ReplyScenario[],
  evaluate?: SearchEvaluator,
  profile?: MlPlanningProfile,
  mineAt?: Square,
): number | null {
  let total = 0;
  for (const { parent, weight, bank, replies } of scenarios) {
    let subtotal = 0;
    for (const reply of replies) {
      const pair = side === "w" ? { w: plan, b: reply } : { w: reply, b: plan };
      const resolved = resolvePlans(parent, bank, pair);
      if (!resolved) return null;
      const assessed = openResolved(resolved.settled);
      const terminal = scOutcome(assessed);
      let score = positionScore(assessed, resolved.bank, side, evaluate);
      if (mineAt && !terminal) {
        const hold = resolvePlans(assessed, resolved.bank, { w: [], b: [] });
        const advance = runnerAdvance(assessed, resolved.bank, side, mineAt);
        if (hold) score = positionScore(openResolved(hold.settled), hold.bank, side, evaluate);
        if (advance) score = Math.min(score, positionScore(openResolved(advance.settled), advance.bank, side, evaluate));
      }
      if (profile?.minePlacement && !terminal) {
        const delayed = plantedMineValue(assessed, side, plan);
        if (delayed > 0) score = Math.min(VALUE_LIMITS.maxNonterminalValue, score + delayed);
      }
      if (!Number.isFinite(score)) throw new Error("Non-finite search score");
      subtotal += score;
    }
    total += weight * subtotal / replies.length;
  }
  return total;
}

export function prepareSearch(snapshot: ScFenSnapshot, ctx: MlPlanningContext, profile?: MlPlanningProfile) {
  const parent = profile?.visibleMines ? visibleMineParent(snapshot, ctx.side) : snapshot;
  const strategic = (limit: number) => shortlist(parent, strategicOptions(ctx), limit);
  const incumbent = strategic(LIMITS.ownPlans);
  const defense = nominatePromotionDefense(parent, ctx, incumbent, profile);
  const defenseKey = defense && planKey(defense.plan);
  const proposalPool = (limit: number) => {
    const pool = strategic(limit);
    if (!defense || pool.some((plan) => planKey(plan) === defenseKey)) return pool;
    return [...pool.slice(0, limit - 1), defense.plan];
  };
  return { parent, incumbent, defense, proposalPool };
}

export function select(snapshot: ScFenSnapshot, ctx: MlPlanningContext, hooks: SearchHooks = {}, profile?: MlPlanningProfile) {
  const prepared = prepareSearch(snapshot, ctx, profile);
  const { parent, incumbent, proposalPool } = prepared;
  const proposed = hooks.propose && incumbent.length > 0
    ? hooks.propose(parent, ctx, incumbent, proposalPool)
    : incumbent;
  return finishSearch(prepared, ctx, hooks, proposed, profile);
}

export function finishSearch(
  prepared: ReturnType<typeof prepareSearch>, ctx: MlPlanningContext, hooks: SearchHooks,
  proposed: readonly Plan[], profile?: MlPlanningProfile,
) {
  const { parent, incumbent, defense } = prepared;
  const baseline = incumbent[0] ?? [];
  const limit = hooks.adaptive ? Math.min(ADAPTIVE_SEARCH.maximum, Math.max(LIMITS.ownPlans, proposed.length)) : LIMITS.ownPlans;
  if (hooks.propose && incumbent.length > 0) {
    if (proposed.length === 0 || proposed.length > limit ||
        planKey(proposed[0]!) !== planKey(baseline) || new Set(proposed.map(planKey)).size !== proposed.length) {
      throw new Error("Invalid search proposals");
    }
  }
  const nominee = profile && tacticalNominee(parent, ctx.side, proposed, profile);
  const tactical = nominee
    ? [...(proposed.length ? proposed.slice(0, limit - 1) : [baseline]), nominee]
    : proposed;
  const ordinary = defense ? [...new Map(
    [baseline, defense.plan, ...(nominee ? [nominee] : []), ...proposed].map((plan) => [planKey(plan), plan]),
  ).values()].slice(0, limit) : tactical;
  let selected = baseline;
  let comparisons = 0;
  const fallback = () => profile?.visibleMines ? visibleMineFallback(parent, ctx.side, baseline) : baseline;
  const critical = parent.ccLives[ctx.side] === 1 || ctx.enemyCcLives === 1;
  if (!critical && ordinary.length < 2) return { baseline, selected: fallback(), comparisons };
  const scenarios = replyScenarios(parent, ctx, profile, hooks.predict);
  if (scenarios.length === 0) return { baseline, selected: fallback(), comparisons };
  const checks = critical ? ccNominees(scenarios, ctx.side) : [];
  const candidates = checks.length ? [...new Map(
    [baseline, checks[0]!, ...(defense ? [defense.plan] : []), ...(nominee ? [nominee] : []),
      ...checks.slice(1), ...ordinary].map(plan => [planKey(plan), plan]),
  ).values()].slice(0, limit) : ordinary;
  if (candidates.length < 2) return { baseline, selected: fallback(), comparisons };
  let bestScore = scorePlan(baseline, ctx.side, scenarios, hooks.evaluate, profile, defense?.mineAt);
  if (bestScore !== null) hooks.onScored?.(baseline);
  const hasTacticalAlternative = checks.length > 0 || defense !== undefined || nominee !== undefined ||
    (profile?.visibleMines && parent.mines?.some((mine) => mine.color !== ctx.side));
  if (bestScore === null && !hasTacticalAlternative) return { baseline, selected, comparisons };
  for (const plan of candidates.slice(1)) {
    const score = scorePlan(plan, ctx.side, scenarios, hooks.evaluate, profile, defense?.mineAt);
    if (score === null) continue;
    hooks.onScored?.(plan);
    comparisons++;
    if (bestScore === null || score > bestScore + 1e-9) {
      bestScore = score;
      selected = plan;
    }
  }
  return { baseline, selected: bestScore === null ? fallback() : selected, comparisons };
}
