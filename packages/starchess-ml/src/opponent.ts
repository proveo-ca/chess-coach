// SPEC: _spec/ml-challenger.puml
import { observeMlParent } from "./context";
import { sequencePlans } from "./sequence";
import type { Plan, SearchHooks } from "./search";

export function safeProxyPlan(plan: Plan) {
  return !plan.some(a => a.kind === "spiderMine" && a.timing === "F" &&
    plan.some(move => move.kind === "classical" && move.from === a.from));
}

export function predictedPlans(observation: string, weights: Float64Array, width: number) {
  const beam = sequencePlans(observation, weights, width, 48);
  const adjusted = ({ plan, score }: typeof beam[number]) =>
    score + (plan.length ? 0 : -4) + (plan.some(action => "promotion" in action && action.promotion) ? 1.5 : 0);
  beam.sort((a, b) => adjusted(b) - adjusted(a));
  const plans = beam.map(x => x.plan).filter(safeProxyPlan);
  if (!plans.length) plans.push([]);
  return plans;
}

export function opponentModel(weights: Float64Array): NonNullable<SearchHooks["predict"]> {
  return (parent, side, bank) => {
    if (parent.queue?.actions.length) throw new Error("Opponent prediction requires an empty queue");
    return predictedPlans(observeMlParent(parent, { side, bank }), weights, 3)[0]!;
  };
}
