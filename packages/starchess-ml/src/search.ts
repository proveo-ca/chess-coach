// SPEC: _spec/ml-architecture-pilot.puml, _spec/ml-architecture-series.puml, _spec/apps/starchess/architecture/ml-adjutant.puml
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

export function strategicShortlist(snapshot: ScFenSnapshot, ctx: MlPlanningContext, limit: number): Plan[] {
  return shortlist(snapshot, strategicOptions(ctx), limit);
}

export function hypotheses(snapshot: ScFenSnapshot, ctx: MlPlanningContext): Hypothesis[] {
  const side = ctx.side;
  const enemy = other(side);
  const liveBoard = placementToMap(snapshot.placement);
  const mines = (snapshot.mines ?? []).filter((mine) => mine.color === side);
  const siegedTanks = (snapshot.siegedTanks ?? []).filter((at) => liveBoard.get(at)?.color === side);
  const known = new Set(siegedTanks);
  const vision = getSideVision(liveBoard, side, {
    mines,
    tankModeFor: (at) => known.has(at) ? "siege" : "tank",
  });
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

export function replyScenarios(snapshot: ScFenSnapshot, context: MlPlanningContext): ReplyScenario[] {
  const enemy = other(context.side);
  return hypotheses(snapshot, context).map((hypothesis) => {
    const ranked = shortlist(hypothesis.parent, {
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
      const score = evaluate && !scOutcome(assessed)
        ? evaluate(assessed, resolved.bank, side, heuristic)
        : heuristic;
      if (!Number.isFinite(score)) throw new Error("Non-finite search score");
      subtotal += score;
    }
    total += weight * subtotal / replies.length;
  }
  return total;
}

export function select(snapshot: ScFenSnapshot, ctx: MlPlanningContext, hooks: SearchHooks = {}) {
  const incumbent = strategicShortlist(snapshot, ctx, LIMITS.ownPlans);
  const candidates = hooks.propose && incumbent.length > 0
    ? hooks.propose(snapshot, ctx, incumbent, (limit) => strategicShortlist(snapshot, ctx, limit))
    : incumbent;
  const baseline = incumbent[0] ?? [];
  if (hooks.propose && incumbent.length > 0) {
    if (candidates.length === 0 || candidates.length > LIMITS.ownPlans ||
        planKey(candidates[0]!) !== planKey(baseline) || new Set(candidates.map(planKey)).size !== candidates.length) {
      throw new Error("Invalid search proposals");
    }
  }
  let selected = baseline;
  let comparisons = 0;
  if (candidates.length < 2) return { baseline, selected, comparisons };
  const scenarios = replyScenarios(snapshot, ctx);
  if (scenarios.length === 0) return { baseline, selected, comparisons };
  const baselineScore = scorePlan(baseline, ctx.side, scenarios, hooks.evaluate);
  if (baselineScore === null) return { baseline, selected, comparisons };
  let bestScore = baselineScore;
  for (const plan of candidates.slice(1)) {
    const score = scorePlan(plan, ctx.side, scenarios, hooks.evaluate);
    if (score === null) continue;
    comparisons++;
    if (score > bestScore + 1e-9) {
      bestScore = score;
      selected = plan;
    }
  }
  return { baseline, selected, comparisons };
}
