// SPEC: _spec/ladder-gate.puml
/** Canonical ladder plan keys — shared by coverage, the runner and the candidate-row builder. */

export type PlanAction = {
  kind: string;
  timing: string;
  color: "w" | "b";
  from: string;
  to?: string;
  unit?: string;
  promotion?: string;
};

const toOf = (action: PlanAction): string | null => {
  if (action.to !== undefined && action.to !== null) return action.to;
  if (action.kind === "spiderMine" || action.kind === "siegeMode") return action.from;
  return null;
};

const KNOWN_ACTION_FIELDS = new Set([
  "kind",
  "timing",
  "color",
  "from",
  "to",
  "unit",
  "promotion",
]);

/** Unknown fields join the key canonically so a future action field can never silently vanish. */
const extraFieldsOf = (action: PlanAction): unknown[] =>
  Object.keys(action)
    .filter((key) => !KNOWN_ACTION_FIELDS.has(key))
    .sort()
    .flatMap((key) => [key, (action as Record<string, unknown>)[key]]);

/** Field-order-independent identity of one action. */
export const actionKey = (action: PlanAction): string =>
  JSON.stringify([
    action.kind,
    action.timing,
    action.color,
    action.from,
    toOf(action),
    action.unit ?? null,
    action.promotion ?? null,
    ...extraFieldsOf(action),
  ]);

/** Canonical identity of a whole plan (empty plan is a legal, comparable pass). */
export const planKey = (actions: readonly PlanAction[]): string =>
  JSON.stringify(actions.map(actionKey));

/** Coarse action-family signature used for family-level coverage/agreement. */
export const familyKey = (actions: readonly PlanAction[]): string => {
  if (actions.length === 0) return "pass";
  if (actions.length === 1) return actions[0]!.kind;
  return actions.map((action) => `${action.kind}:${action.timing}`).join("+");
};
