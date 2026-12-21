// SPEC: _spec/ml-live-evaluation.puml
import { planKey } from "@chess-coach/contracts/plan";
import { beginScTurn, scOutcome, type ScFenSnapshot, type StarChessColor } from "@chess-coach/starchess-core/engine";
import { COMPONENT_KEYS, evaluatePosition, type EvaluationComponents } from "./evaluation";
import { resolvePlans, type Plan } from "./search";

export type ProjectionScenario = {
  parent: ScFenSnapshot;
  bank: Record<StarChessColor, number>;
  reply: Plan;
  weight: number;
};

function components(value: (key: keyof EvaluationComponents) => number): EvaluationComponents {
  return Object.fromEntries(COMPONENT_KEYS.map(key => [key, value(key)])) as EvaluationComponents;
}

export function projectedPosition(side: StarChessColor, plan: Plan, scenario: ProjectionScenario) {
  const { parent, bank, reply } = scenario;
  if (plan.some(a => a.color !== side) || reply.some(a => a.color === side)) return null;
  const step = resolvePlans(parent, bank, side === "w" ? { w: plan, b: reply } : { w: reply, b: plan });
  if (!step) return null;
  const next = scOutcome(step.settled) ? step.settled : beginScTurn(step.settled).next;
  return evaluatePosition(next, step.bank, side);
}

export function comparePlans(side: StarChessColor, plans: readonly Plan[], scenarios: readonly ProjectionScenario[]) {
  const mass = scenarios.reduce((sum, s) => sum + s.weight, 0);
  if (!plans.length || !mass || mass > 1_000_000 || scenarios.some(s =>
    !Number.isSafeInteger(s.weight) || s.weight <= 0 || s.parent.turn !== scenarios[0]!.parent.turn ||
    s.parent.phase !== "P" || s.parent.queue?.actions.length || scOutcome(s.parent))) {
    throw new Error("Invalid simultaneous projection");
  }
  function average(fields: EvaluationComponents[]) {
    let carry = 0;
    return components(key => {
      const value = fields.reduce((sum, c, i) => sum + c[key] * scenarios[i]!.weight, carry);
      const points = Math.sign(value) * Math.round(Math.abs(value) / mass);
      carry = value - points * mass;
      return points || 0;
    });
  }
  const start = average(scenarios.map(s => evaluatePosition(s.parent, s.bank, side).components));
  const total = (c: EvaluationComponents) => COMPONENT_KEYS.reduce((sum, k) => sum + c[k], 0);
  const scores = plans.map(plan => {
    const fields: EvaluationComponents[] = [];
    for (const scenario of scenarios) {
      const projected = projectedPosition(side, plan, scenario);
      if (!projected) return null;
      fields.push(projected.components);
    }
    const expected = average(fields);
    return {
      plan: planKey(plan), expected, points: total(expected), delta: total(expected) - total(start),
      changes: components(k => expected[k] - start[k]),
    };
  });
  const incumbent = scores[0];
  if (!incumbent) throw new Error("Incumbent cannot be resolved in all scenarios");
  const best = Math.max(...scores.map(row => row?.points ?? -Infinity));
  return scores.map(row => row && ({
    ...row, gain: row.points - incumbent.points, regret: best - row.points,
    relative: components(k => row.expected[k] - incumbent.expected[k]),
  }));
}
