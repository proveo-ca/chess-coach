// SPEC: _spec/ladder-gate.puml
import { strategicCandidates } from "@chess-coach/starchess-core";
import type { ScActionInput, ScFenSnapshot, StarChessColor } from "@chess-coach/starchess-core/engine";
import { openGame, settleGame } from "../../../contracts/src/game-session";
import { drawStream } from "../rng";
import { ENUMERATION_VERSION, enumerateCandidates } from "@chess-coach/policy";
import { validatePlanAgainstParent } from "./drivers";
import { openingForSeed } from "./openings";
import { deriveLadderStream } from "./rng";
import { strategicDriver } from "./strategic-script";

/** Canonical ladder plan keys. */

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

/** One harvested planning window: everything the probe needs, nothing hidden. */
export type CoveragePosition = {
  snapshot: ScFenSnapshot;
  side: StarChessColor;
  observationJson: string;
  strategicCtx: Parameters<typeof strategicCandidates>[1];
};

export type CoverageFamilyRow = {
  family: string;
  total: number;
  exactPresent: number;
  signaturePresent: number;
  missingExamples: readonly string[];
};

export type CoverageReport = {
  version: "chess-coach.ladder-coverage.v1";
  enumerationVersion: typeof ENUMERATION_VERSION;
  positions: number;
  teacherNullWindows: number;
  /** Most-missing families first — the inject-vs-redefine decision's input. */
  perFamily: readonly CoverageFamilyRow[];
  stacksRollup: { total: number; exactPresent: number };
  overall: { plans: number; exactCoverage: number; signatureCoverage: number };
  enumeration: {
    meanCandidates: number;
    stopReasons: Record<"capacity" | "attempts" | "exhausted" | "terminal", number>;
  };
  /** Positions whose teacher list exceeded the defensive 4096 cap. */
  teacherTruncatedWindows: number;
};

/**
 * Measure how much of the strategic teacher's ranked candidate list is
 * present in the ML enumerated action set. Pure: no game state is mutated,
 * and `strategicCandidates`/`applyCandidate` internals stay core's own
 * `addScAction` paths.
 */
export function coverageProbe(positions: readonly CoveragePosition[]): CoverageReport {
  const MAX_TEACHER_LIST = 4096;
  const families = new Map<string, { total: number; exact: number; signature: number; missing: string[] }>();
  const stopReasons = { capacity: 0, attempts: 0, exhausted: 0, terminal: 0 };
  let candidatesSum = 0;
  let teacherNullWindows = 0;
  let teacherTruncatedWindows = 0;
  let plans = 0;
  let exactAll = 0;
  let signatureAll = 0;
  let stackTotal = 0;
  let stackExact = 0;

  for (const position of positions) {
    const enumerated = enumerateCandidates(position.observationJson);
    candidatesSum += enumerated.candidates.length;
    stopReasons[enumerated.stopReason] += 1;
    const keys = new Set(enumerated.candidates.map((candidate) => planKey(candidate.actions)));
    const mlFamilies = new Set(enumerated.candidates.map((candidate) => familyKey(candidate.actions)));

    const built = strategicCandidates(position.snapshot, position.strategicCtx);
    if (built === null) {
      teacherNullWindows += 1;
      continue;
    }
    if (built.candidates.length > MAX_TEACHER_LIST) teacherTruncatedWindows += 1;
    for (const candidate of built.candidates.slice(0, MAX_TEACHER_LIST)) {
      const key = planKey(candidate.actions);
      const family = familyKey(candidate.actions);
      const exact = keys.has(key);
      const signature = mlFamilies.has(family);
      plans += 1;
      if (exact) exactAll += 1;
      if (signature) signatureAll += 1;
      if (candidate.actions.length >= 2) {
        stackTotal += 1;
        if (exact) stackExact += 1;
      }
      let row = families.get(family);
      if (!row) {
        row = { total: 0, exact: 0, signature: 0, missing: [] };
        families.set(family, row);
      }
      row.total += 1;
      if (exact) row.exact += 1;
      if (signature) row.signature += 1;
      if (!exact && row.missing.length < 8) row.missing.push(key);
    }
  }

  const perFamily = [...families.entries()]
    .map(([family, row]) => ({
      family,
      total: row.total,
      exactPresent: row.exact,
      signaturePresent: row.signature,
      missingExamples: row.missing,
    }))
    .sort(
      (x, y) =>
        y.total - y.exactPresent - (x.total - x.exactPresent) || (x.family < y.family ? -1 : 1),
    );

  return {
    version: "chess-coach.ladder-coverage.v1",
    enumerationVersion: ENUMERATION_VERSION,
    positions: positions.length,
    teacherNullWindows,
    perFamily,
    stacksRollup: { total: stackTotal, exactPresent: stackExact },
    overall: {
      plans,
      exactCoverage: plans === 0 ? 0 : exactAll / plans,
      signatureCoverage: plans === 0 ? 0 : signatureAll / plans,
    },
    enumeration: {
      meanCandidates: positions.length === 0 ? 0 : candidatesSum / positions.length,
      stopReasons,
    },
    teacherTruncatedWindows,
  };
}

if (strategicDriver.kind !== "snapshot") throw new Error("Coverage: TEACHER_DRIVER");
const strategicPlan = strategicDriver.plan;

/** Harvest real strategic-vs-strategic positions and measure their coverage. */
export async function buildCoverageCorpus(options: {
  seeds: readonly number[];
  units: number;
  /** Defensive cap per game (the 45-turn engine cap still ends real games). Default 64. */
  maxWindows?: number;
}): Promise<{ positions: readonly CoveragePosition[]; report: CoverageReport }> {
  if (!Array.isArray(options.seeds) || options.seeds.length === 0) {
    throw new Error("Coverage corpus: SEEDS");
  }
  if (options.seeds.some((seed) => !Number.isSafeInteger(seed) || seed < 0)) {
    throw new Error("Coverage corpus: SEED");
  }
  if (new Set(options.seeds).size !== options.seeds.length) {
    throw new Error("Coverage corpus: SEED_DUPLICATE");
  }
  if (!Number.isSafeInteger(options.units) || options.units < 1) {
    throw new Error("Coverage corpus: UNITS");
  }
  const maxWindows = options.maxWindows ?? 64;
  if (!Number.isSafeInteger(maxWindows) || maxWindows < 1 || maxWindows > 64) {
    throw new Error("Coverage corpus: MAX_WINDOWS");
  }

  const positions: CoveragePosition[] = [];
  for (const seedIndex of options.seeds) {
    for (let unit = 0; unit < options.units; unit += 1) {
      const opening = openingForSeed(seedIndex);
      let session = opening.session;
      const gameId = `coverage:${seedIndex}:${unit}`;
      const streamState = {
        w: deriveLadderStream(gameId, "w", "strategic"),
        b: deriveLadderStream(gameId, "b", "strategic"),
      };
      const makeRng = (side: "w" | "b"): (() => number) => {
        const rng = (): number => {
          const draw = drawStream(streamState[side]);
          streamState[side] = draw.after;
          return draw.uniform;
        };
        return rng;
      };

      let windows = 0;
      while (session.phase !== "terminal" && windows < maxWindows) {
        const opened = openGame(session);
        session = opened.session;
        if (session.phase === "terminal") break;

        const plans: { w: readonly ScActionInput[]; b: readonly ScActionInput[] } = { w: [], b: [] };
        const bank = structuredClone(session.bank);
        for (const side of ["w", "b"] as const) {
          const ctx = {
            side,
            storedFor: bank[side],
            bank,
            kvs: session.beliefs.kvs.perSide[side],
            ccIntel: session.beliefs.ccIntel.perSide[side],
            runnerMemory: session.beliefs.runner.perSide[side],
            attackerMemory: session.beliefs.attacker.perSide[side],
            movetimeMs: 0 as const,
            rng: makeRng(side),
          };
          positions.push({
            snapshot: structuredClone(session.snapshot),
            side,
            observationJson: JSON.stringify(session.recipients[side].observation),
            strategicCtx: {
              color: side,
              storedFor: (color: StarChessColor) => bank[color],
              kvs: ctx.kvs,
              ccIntel: ctx.ccIntel,
              runnerMemory: ctx.runnerMemory,
              attackerMemory: ctx.attackerMemory,
            },
          });
          const result = await strategicPlan(structuredClone(session.snapshot), ctx);
          plans[side] = validatePlanAgainstParent(session.snapshot, side, bank, result.actions).actions;
        }
        const settled = settleGame(session, plans);
        session = settled.session;
        windows += 1;
      }
    }
  }
  return { positions, report: coverageProbe(positions) };
}
