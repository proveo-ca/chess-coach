// SPEC: _spec/ml-architecture-series.puml, _spec/apps/starchess/architecture/ml-adjutant.puml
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
  placementToMap,
  scOutcome,
  UNIT_COST,
  type ScActionInput,
  type ScFenSnapshot,
  type StarChessColor,
} from "@chess-coach/starchess-core/engine";
import type { MlPlanningContext } from "./context";
import { plantedMineValue, tacticalNominee, visibleMineFallback, visibleMineParent, type MlPlanningProfile } from "./tactics";
import { VALUE_LIMITS } from "./value";

type Side = StarChessColor;
type Bank = Record<Side, number>;
export type Plan = readonly ScActionInput[];
type Hypothesis = { parent: ScFenSnapshot; bank: Bank; weight: number };
type ReplyScenario = Hypothesis & { replies: readonly Plan[] };

export type SearchProposer = (
  snapshot: ScFenSnapshot,
  ctx: MlPlanningContext,
  incumbent: readonly Plan[],
  strategic: (limit: number) => Plan[],
) => readonly Plan[];
export type SearchEvaluator = (snapshot: ScFenSnapshot, bank: Bank, side: Side, heuristic: number) => number;
export type SearchHooks = { propose?: SearchProposer; evaluate?: SearchEvaluator };

export const LIMITS = {
  ownPlans: 4,
  enemyPlans: 2,
  ccHypotheses: 2,
  assumedEnemyBank: 4,
  minimumGhostConfidence: 0.5,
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
  const excluded = new Set(intel.excluded);
  const guesses = visibleCC
    ? [{ square: visibleCC, p: 1 }]
    : [...intel.dist]
      .filter(({ square, p }) => p > 0 && !excluded.has(square) && openFog(square))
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
        ccLives: { w: CC_MAX_LIVES, b: CC_MAX_LIVES, [side]: snapshot.ccLives[side] },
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

export function replyScenarios(snapshot: ScFenSnapshot, context: MlPlanningContext, profile?: MlPlanningProfile): ReplyScenario[] {
  const enemy = other(context.side);
  return hypotheses(snapshot, context, profile).map((hypothesis) => {
    const parent = profile?.visibleMines ? visibleMineParent(hypothesis.parent, enemy) : hypothesis.parent;
    const ranked = shortlist(parent, {
      color: enemy,
      storedFor: (side) => hypothesis.bank[side],
      rng: () => 0.5,
    }, LIMITS.enemyPlans);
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

export function scorePlan(
  plan: Plan,
  side: Side,
  scenarios: readonly ReplyScenario[],
  evaluate?: SearchEvaluator,
  profile?: MlPlanningProfile,
): number | null {
  let total = 0;
  for (const { parent, weight, bank, replies } of scenarios) {
    let subtotal = 0;
    for (const reply of replies) {
      const pair = side === "w" ? { w: plan, b: reply } : { w: reply, b: plan };
      const resolved = resolvePlans(parent, bank, pair);
      if (!resolved) return null;
      const assessed = scOutcome(resolved.settled) ? resolved.settled : beginScTurn(resolved.settled).next;
      const heuristic = value(assessed, resolved.bank, side);
      const terminal = scOutcome(assessed);
      let score = evaluate && !terminal ? evaluate(assessed, resolved.bank, side, heuristic) : heuristic;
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

export function select(snapshot: ScFenSnapshot, ctx: MlPlanningContext, hooks: SearchHooks = {}, profile?: MlPlanningProfile) {
  const parent = profile?.visibleMines ? visibleMineParent(snapshot, ctx.side) : snapshot;
  const strategic = (limit: number) => shortlist(parent, strategicOptions(ctx), limit);
  const incumbent = strategic(LIMITS.ownPlans);
  const proposed = hooks.propose && incumbent.length > 0
    ? hooks.propose(parent, ctx, incumbent, strategic)
    : incumbent;
  const baseline = incumbent[0] ?? [];
  if (hooks.propose && incumbent.length > 0) {
    if (proposed.length === 0 || proposed.length > LIMITS.ownPlans ||
        planKey(proposed[0]!) !== planKey(baseline) || new Set(proposed.map(planKey)).size !== proposed.length) {
      throw new Error("Invalid search proposals");
    }
  }
  const nominee = profile && tacticalNominee(parent, ctx.side, proposed, profile);
  const candidates = nominee
    ? [...(proposed.length ? proposed.slice(0, LIMITS.ownPlans - 1) : [baseline]), nominee]
    : proposed;
  let selected = baseline;
  let comparisons = 0;
  const fallback = () => profile?.visibleMines ? visibleMineFallback(parent, ctx.side, baseline) : baseline;
  if (candidates.length < 2) return { baseline, selected: fallback(), comparisons };
  const scenarios = replyScenarios(parent, ctx, profile);
  if (scenarios.length === 0) return { baseline, selected: fallback(), comparisons };
  let bestScore = scorePlan(baseline, ctx.side, scenarios, hooks.evaluate, profile);
  const hasTacticalAlternative = nominee !== undefined ||
    (profile?.visibleMines && parent.mines?.some((mine) => mine.color !== ctx.side));
  if (bestScore === null && !hasTacticalAlternative) return { baseline, selected, comparisons };
  for (const plan of candidates.slice(1)) {
    const score = scorePlan(plan, ctx.side, scenarios, hooks.evaluate, profile);
    if (score === null) continue;
    comparisons++;
    if (bestScore === null || score > bestScore + 1e-9) {
      bestScore = score;
      selected = plan;
    }
  }
  return { baseline, selected: bestScore === null ? fallback() : selected, comparisons };
}
