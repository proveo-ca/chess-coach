// SPEC: _spec/ladder-gate.puml, _spec/ladder-runtime.puml, _spec/apps/starchess/architecture/ml-adjutant.puml
import type { ScActionInput, SpawnPiece, Square, StarChessColor } from "@chess-coach/starchess-core/engine";
import { decodeCandidate, type Candidate } from "./candidate";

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

/** Defensive unwrap: engine input fields are optional; candidate rows are strict. */
const requiredTo = (to: Square | undefined): Square => {
  if (to === undefined) throw new Error("Candidate row: INJECTED_ACTION_TO");
  return to;
};
const carrierPromotion = (promotion: SpawnPiece | undefined): "n" | "b" | "r" | "q" => {
  if (promotion === undefined || promotion === "p") throw new Error("Candidate row: INJECTED_ACTION_PROMOTION");
  return promotion;
};
const spawnUnit = (unit: SpawnPiece | undefined): SpawnPiece => {
  if (unit === undefined) throw new Error("Candidate row: INJECTED_ACTION_UNIT");
  return unit;
};

/**
 * Canonicalize one engine action into the strict candidate-action shape.
 */
export const toCandidateAction = (action: ScActionInput): Candidate["actions"][number] => {
  switch (action.kind) {
    case "classical":
      return action.promotion === undefined
        ? { kind: "classical", timing: "C", color: action.color, from: action.from, to: requiredTo(action.to) }
        : { kind: "classical", timing: "C", color: action.color, from: action.from, to: requiredTo(action.to), promotion: carrierPromotion(action.promotion) };
    case "deploy":
      return { kind: "deploy", timing: action.timing, color: action.color, from: action.from, to: requiredTo(action.to), unit: spawnUnit(action.unit) };
    case "stimStep":
      return action.promotion === undefined
        ? { kind: "stimStep", timing: action.timing, color: action.color, from: action.from, to: requiredTo(action.to) }
        : { kind: "stimStep", timing: action.timing, color: action.color, from: action.from, to: requiredTo(action.to), promotion: carrierPromotion(action.promotion) };
    case "spiderMine":
      return { kind: "spiderMine", timing: action.timing, color: action.color, from: action.from };
    case "charonMissiles":
      return { kind: "charonMissiles", timing: action.timing, color: action.color, from: action.from, to: requiredTo(action.to) };
    case "siegeMode":
      return { kind: "siegeMode", timing: action.timing, color: action.color, from: action.from };
    case "tacticalJump":
      return { kind: "tacticalJump", timing: action.timing, color: action.color, from: action.from, to: requiredTo(action.to) };
  }
};

export type InjectedCandidateRow = {
  /** Strictly validated candidate JSON — one row, ready for the ML action set. */
  row: string;
  /** The canonicalized actions (the row's parsed form). */
  actions: Candidate["actions"];
  /** Canonical identity of the source plan (verified equal to the row's own). */
  key: string;
};

/**
 * Build one strict candidate row from a committed teacher plan.
 */
export const injectedCandidateRow = (
  actions: readonly ScActionInput[],
  side: StarChessColor,
): InjectedCandidateRow | null => {
  try {
    const canonical = actions.map(toCandidateAction);
    const row = JSON.stringify({ version: "chess-coach.candidate.v1" as const, actions: canonical });
    const decoded = decodeCandidate(row, side);
    const key = planKey(actions);
    if (planKey(decoded.actions) !== key) return null;
    return { row, actions: decoded.actions, key };
  } catch {
    return null;
  }
};
