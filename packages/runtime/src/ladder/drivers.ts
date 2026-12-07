// SPEC: _spec/ladder-runtime.puml
import { AddScActionError, addScAction, UNIT_COST } from "@chess-coach/starchess-core/engine";
import type {
  AttackerMemory,
  CCIntel,
  KnownVsSeen,
  RunnerMemory,
} from "@chess-coach/starchess-core";
import type { ScActionInput, ScFenSnapshot, StarChessColor } from "@chess-coach/starchess-core/engine";
import { decodeNativeIntents } from "../../../contracts/src/native-intents";
import type { LadderScriptId } from "./schedule";

/** Driver contracts for one ladder seat in one planning window. */

export type LadderSnapshotContext = {
  side: StarChessColor;
  /** This side's live stored minerals (mirror of the app host's economy field). */
  storedFor: number;
  /** Full arena bank — the shipped scripts read the opponent's estimate through it. */
  bank: Readonly<Record<StarChessColor, number>>;
  kvs: KnownVsSeen;
  ccIntel: CCIntel | null;
  runnerMemory: RunnerMemory | null;
  attackerMemory: AttackerMemory | null;
  /** Pure baselines only — no engine feed, ever. */
  movetimeMs: 0;
  rng: () => number;
  observationJson?: string;
};

export type LadderRecipientContext = {
  side: StarChessColor;
  observationJson: string;
  budgetMs: number;
  clockNs: () => bigint;
  rng: () => number;
  /**
   * The hoisted strategic teacher's committed plan for this window, offered
   * to the ML seat as one extra candidate row (v2 action-space injection).
   * Absent on non-injected seats; already-validated against the parent.
   */
  injectedActions?: readonly ScActionInput[];
};

export type LadderPlan = {
  actions: readonly ScActionInput[];
  /** Set only by a driver's explicit smoke-mode fallback (never during strength measurement). */
  fallback?: boolean;
  /** How many injected rows the driver actually appended (0 or 1). */
  injectedCount?: 0 | 1;
};

export type LadderSideDriver =
  | {
      kind: "snapshot";
      scriptId: LadderScriptId;
      recipientObservation?: true;
      plan(snapshot: ScFenSnapshot, ctx: LadderSnapshotContext): LadderPlan | Promise<LadderPlan>;
    }
  | {
      kind: "recipient";
      scriptId: LadderScriptId;
      plan(ctx: LadderRecipientContext): LadderPlan | Promise<LadderPlan>;
    };

/** Authoritative admission failure for one side's plan. */
export class LadderPlanRejection extends Error {
  constructor(
    readonly side: StarChessColor,
    readonly code: "MINERALS" | AddScActionError["code"],
  ) {
    super(`Ladder plan rejection: ${side} ${code}`);
    this.name = "LadderPlanRejection";
  }
}

/** A seat exceeded its planning budget — the runner aborts the game honestly. */
export class LadderTimeoutError extends Error {
  constructor(readonly side: StarChessColor) {
    super(`Ladder timeout: ${side}`);
    this.name = "LadderTimeoutError";
  }
}

/** Normalize one side's plan against the exact parent snapshot both seats saw. */
export function validatePlanAgainstParent(
  parent: ScFenSnapshot,
  side: StarChessColor,
  bank: Readonly<Record<StarChessColor, number>>,
  actions: readonly ScActionInput[],
): { actions: readonly ScActionInput[]; spend: number } {
  const normalized = decodeNativeIntents(JSON.stringify(actions), side);
  let staged = structuredClone(parent);
  let spend = 0;
  for (const action of normalized) {
    if (action.kind === "deploy") spend += UNIT_COST[action.unit];
    if (spend > bank[side]) throw new LadderPlanRejection(side, "MINERALS");
    try {
      staged = addScAction({ snapshot: staged, action }).snapshot;
    } catch (error) {
      if (error instanceof AddScActionError) throw new LadderPlanRejection(side, error.code);
      throw error;
    }
  }
  return { actions: normalized, spend };
}
