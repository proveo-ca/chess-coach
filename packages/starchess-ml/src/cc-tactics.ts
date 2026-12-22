// SPEC: _spec/ml-cc-tracking.puml
import { planKey } from "@chess-coach/contracts/plan";
import { adjacentSquares } from "@chess-coach/starchess-core";
import {
  attacksSquare, findCC, getSideVision, placementToMap, rayBetween, scMovesFor, scMovesFrom,
  specialGasCost, UNIT_COST, type ScActionInput, type ScMove, type Square, type StarChessColor,
} from "@chess-coach/starchess-core/engine";
import type { Hypothesis, Plan, ReplyScenario } from "./search";

type Check = { plan: Plan; from: Square };

export function checkingPlans({ parent, bank }: Hypothesis, side: StarChessColor): Check[] {
  const board = placementToMap(parent.placement);
  const center = findCC(board, side);
  const target = findCC(board, side === "w" ? "b" : "w");
  if (!center || !target) return [];
  const direct: Check[] = [];
  const mobile: Check[] = [];
  const canCheck = (at: Square) => attacksSquare(board, at, target) && getSideVision(board, side, {
    mines: parent.mines,
    tankModeFor: sq => parent.siegedTanks?.includes(sq) ? "siege" : "tank",
  }).litSquares.has(target);

  function advance(move: ScMove, prefix: Plan) {
    if (move.dropsAtResolve || move.firesInPlace || move.hostileMineOnTo) return;
    const { from, to, color, promotion } = move;
    const actor = board.get(from)!;
    board.delete(from);
    board.set(to, { color, type: promotion ?? actor.type });
    if (canCheck(to)) {
      const action: ScActionInput = { kind: "classical", timing: "C", from, to, color, ...(promotion && { promotion }) };
      mobile.push({ plan: [...prefix, action], from: to });
    }
    board.set(from, actor);
    if (move.capture) board.set(to, move.capture);
    else board.delete(to);
  }

  for (const [at, piece] of board) {
    if (piece.color === side && canCheck(at)) direct.push({ plan: [], from: at });
  }
  for (const move of scMovesFor(board, side, parent)) advance(move, []);
  if (parent.gas[side] >= specialGasCost("deploy")) {
    for (const to of adjacentSquares(center, new Set(board.keys()))) {
      for (const unit of ["p", "n", "b", "r", "q"] as const) {
        if (UNIT_COST[unit] > bank[side]) continue;
        const deploy: ScActionInput = { kind: "deploy", timing: "B", color: side, from: center, to, unit };
        board.set(to, { color: side, type: unit });
        if (canCheck(to)) direct.push({ plan: [deploy], from: to });
        for (const move of scMovesFrom(board, to, side, parent)) advance(move, [deploy]);
        board.delete(to);
      }
    }
  }
  return [...direct, ...mobile];
}

export function ccNominees(scenarios: readonly ReplyScenario[], side: StarChessColor): Plan[] {
  const candidates = new Map<string, { plan: Plan; weight: number; attacker?: Square }>();
  for (const scenario of scenarios) {
    const { parent, threat, bank, weight } = scenario;
    const board = placementToMap(parent.placement);
    const center = findCC(board, side);
    if (!center || (!threat && parent.ccLives[side === "w" ? "b" : "w"] !== 1)) continue;
    const line = threat ? rayBetween(threat, center) : [];
    const block = line.at(-1);
    const shield = block && !board.has(block) && bank[side] >= UNIT_COST.p && parent.gas[side] >= specialGasCost("deploy")
      ? { kind: "deploy", timing: "F", color: side, from: center, to: block, unit: "p" } as const : undefined;
    const offer = (plan: Plan, priority: number, attacker?: Square) => {
      const key = planKey(plan);
      candidates.set(key, { plan, attacker, weight: (candidates.get(key)?.weight ?? 0) + weight * priority });
    };
    if (shield) offer([shield], 1);
    for (const { plan, from } of checkingPlans(scenario, side)) {
      const blocks = line.includes(from) || from === threat;
      offer(plan, blocks ? 3 : 1, from);
      const action = plan[0];
      if (shield && !blocks && plan.length === 1 && action?.kind === "classical" && action.from !== center) {
        offer([action, shield], 3, from);
      }
    }
  }
  const ranked = [...candidates.values()].sort((a, b) => b.weight - a.weight);
  const best = ranked[0];
  if (!best) return [];
  const alternative = ranked.find(item => item.attacker !== best.attacker);
  return alternative ? [best.plan, alternative.plan] : [best.plan];
}
