// SPEC: _spec/ladder-runtime.puml
import type {} from "bun";
import { createHash } from "node:crypto";
import { scOutcome } from "@chess-coach/starchess-core";
import type { ScActionInput, ScFenSnapshot } from "@chess-coach/starchess-core/engine";
import { openGame, settleGame } from "../../../contracts/src/game-session";
import { GameAdmissionError } from "../../../contracts/src/game-session";
import type { GameSession, GameTransition } from "../../../contracts/src/game-session";
import type { StreamState } from "../../../contracts/src/episode";
import { drawStream } from "../rng";
import { ENUMERATION_VERSION, FEATURE_VERSION, enumerateCandidates } from "@chess-coach/policy";
import { familyKey, planKey } from "./coverage";
import {
  LadderPlanRejection,
  LadderTimeoutError,
  type LadderPlan,
  type LadderRecipientContext,
  type LadderSideDriver,
  type LadderSnapshotContext,
  validatePlanAgainstParent,
} from "./drivers";
import { OPENING_VERSION, openingForSeed } from "./openings";
import { ladderGameShape } from "./record";
import type { LadderDecision, LadderGameRecord } from "./record";
export type { LadderGameRecord } from "./record";
import { deriveLadderStream, type LadderStreamPurpose } from "./rng";
import type { LadderSchedule, LadderScriptId, PairedUnit } from "./schedule";
import { strategicDriver } from "./strategic-script";

const SIDES = ["w", "b"] as const;
type Side = (typeof SIDES)[number];
const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");

/** Normalize the engine outcome union into the record's fixed {winner, draw} shape. */
const outcomeOf = (snapshot: ScFenSnapshot): { winner: Side | null; draw: boolean } | null => {
  const value = scOutcome(snapshot);
  if (value === null) return null;
  return value.winner === null
    ? { winner: null, draw: true }
    : { winner: value.winner, draw: false };
};

export type LadderRunnerConfig = {
  /** Stateless drivers; all per-game randomness arrives through the context. */
  scripts: Readonly<Record<LadderScriptId, LadderSideDriver>>;
  /** Defensive window cap (the 45-turn engine cap decides real games). Default 64. */
  maxWindows?: number;
  /** Per-window planning budget for recipient drivers. Default 2000ms. */
  mlBudgetMs?: number;
  clockNs?: () => bigint;
  /** Shadow-teacher decisions are recorded for seats playing these script ids. */
  probeTeacherOn?: readonly LadderScriptId[];
  /** Model identity stamped into every record's provenance. */
  provenance?: {
    modelId: string;
    scorerKind?: "none" | "synthetic" | "native";
    policyMode?: "argmax" | "sample";
  };
};

/** Run every unit of a schedule, both colour halves, in deterministic order. */
export async function runSchedule(
  ladder: LadderSchedule,
  config: LadderRunnerConfig,
): Promise<LadderGameRecord[]> {
  const records: LadderGameRecord[] = [];
  for (const unit of ladder.units) {
    records.push(await runLadderGame(unit, 0, config));
    records.push(await runLadderGame(unit, 1, config));
  }
  return records;
}

/** Play one half of one paired unit through the common-parent arbiter. */
export async function runLadderGame(
  unit: PairedUnit,
  half: 0 | 1,
  config: LadderRunnerConfig,
): Promise<LadderGameRecord> {
  const clockNs = config.clockNs ?? process.hrtime.bigint;
  const maxWindows = config.maxWindows ?? 64;
  const mlBudgetMs = Math.max(1, Math.trunc(config.mlBudgetMs ?? 2000));
  const provenance = {
    // The package-boundary import widens this constant's literal type here;
    // the record shape's z.literal pins the runtime value regardless.
    enumerationVersion: ENUMERATION_VERSION as LadderGameRecord["provenance"]["enumerationVersion"],
    featureVersion: FEATURE_VERSION,
    modelId: config.provenance?.modelId ?? "none",
    scorerKind: config.provenance?.scorerKind ?? ("none" as const),
    policyMode: config.provenance?.policyMode ?? ("argmax" as const),
  };

  const colourOfA: Side = half === 0 ? "w" : "b";
  const gameId = `${unit.unitId}:${colourOfA}`;
  const scriptOf = (side: Side): LadderScriptId => (side === colourOfA ? unit.a : unit.b);
  const drivers: Record<Side, LadderSideDriver> = {
    w: driverFor(config, scriptOf("w")),
    b: driverFor(config, scriptOf("b")),
  };
  const probeSides = new Set(config.probeTeacherOn ?? []);

  const purposeOf = (side: Side): LadderStreamPurpose =>
    drivers[side].kind === "snapshot" ? "strategic" : "selection";
  const streamState: Record<Side, StreamState> = {
    w: deriveLadderStream(gameId, "w", purposeOf("w")),
    b: deriveLadderStream(gameId, "b", purposeOf("b")),
  };
  const probeState: Record<Side, StreamState> = {
    w: deriveLadderStream(gameId, "w", "probe"),
    b: deriveLadderStream(gameId, "b", "probe"),
  };
  const makeRng = (side: Side): (() => number) => {
    const rng = (): number => {
      const draw = drawStream(streamState[side]);
      streamState[side] = draw.after;
      return draw.uniform;
    };
    return rng;
  };
  const makeProbeRng = (side: Side): (() => number) => {
    const rng = (): number => {
      const draw = drawStream(probeState[side]);
      probeState[side] = draw.after;
      return draw.uniform;
    };
    return rng;
  };

  // The session's own belief folds carry the prologue and every live transition;
  // the teacher probe and the observation projection read the same objects.
  const opening = openingForSeed(unit.seed.seedIndex);
  let session: GameSession = opening.session;

  const counters = {
    w: { fallbacks: 0, rejections: 0, timeouts: 0, scoreCalls: 0 },
    b: { fallbacks: 0, rejections: 0, timeouts: 0, scoreCalls: 0 },
  };
  const timing: Record<Side, { calls: number; totalMs: number; maxMs: number }> = {
    w: { calls: 0, totalMs: 0, maxMs: 0 },
    b: { calls: 0, totalMs: 0, maxMs: 0 },
  };
  const decisions: LadderDecision[] = [];

  let status: "finished" | "aborted" = "finished";
  let outcome: { winner: Side | null; draw: boolean } | null = null;
  let abort: {
    side: Side;
    reason: "timeout" | "admission" | "crash" | "progress-cap";
    window: number;
    code: string | null;
  } | null = null;
  let usedFallback = false;
  let windows = 0;

  const snapshotContext = (side: Side): LadderSnapshotContext => ({
    side,
    storedFor: session.bank[side],
    bank: session.bank,
    kvs: session.beliefs.kvs.perSide[side],
    ccIntel: session.beliefs.ccIntel.perSide[side],
    runnerMemory: session.beliefs.runner.perSide[side],
    attackerMemory: session.beliefs.attacker.perSide[side],
    movetimeMs: 0,
    rng: makeRng(side),
  });

  const recordDecision = async (side: Side, plan: LadderPlan, window: number): Promise<void> => {
    const observationJson = JSON.stringify(session.recipients[side].observation);
    const enumerated = enumerateCandidates(observationJson);
    const keys = enumerated.candidates.map((candidate) => planKey(candidate.actions));
    let teacherKey: string | null = null;
    let teacherFamily = "error";
    let teacherRank: number | null = null;
    let exactAgreement = false;
    let familyAgreement = false;
    try {
      if (strategicDriver.kind !== "snapshot") throw new Error("Ladder probe: TEACHER_DRIVER");
      const teacher = await strategicDriver.plan(structuredClone(session.snapshot), {
        ...snapshotContext(side),
        rng: makeProbeRng(side),
      });
      teacherKey = planKey(teacher.actions);
      teacherFamily = familyKey(teacher.actions);
      teacherRank = keys.indexOf(teacherKey);
      if (teacherRank === -1) teacherRank = null;
      exactAgreement = planKey(plan.actions) === teacherKey;
      familyAgreement = familyKey(plan.actions) === teacherFamily;
    } catch {
      teacherKey = null;
      teacherFamily = "error";
      teacherRank = null;
    }
    decisions.push({
      window,
      side,
      observationDigest: sha256(observationJson),
      enumeratedCount: keys.length,
      enumeratedKeysDigest: sha256(JSON.stringify(keys)),
      learnerKey: planKey(plan.actions),
      learnerFamily: familyKey(plan.actions),
      teacherKey,
      teacherFamily,
      teacherRank,
      exactAgreement,
      familyAgreement,
    });
  };

  game: while (true) {
    if (session.phase === "terminal") {
      status = "finished";
      outcome = outcomeOf(session.snapshot) ?? { winner: null, draw: true };
      break;
    }
    if (windows >= maxWindows) {
      status = "aborted";
      abort = { side: "w", reason: "progress-cap", window: windows, code: null };
      break;
    }

    const opened = openGame(session);
    session = opened.session;
    if (session.phase === "terminal") {
      status = "finished";
      outcome = outcomeOf(session.snapshot) ?? { winner: null, draw: true };
      break;
    }

    const plans: { w: readonly ScActionInput[]; b: readonly ScActionInput[] } = { w: [], b: [] };
    for (const side of SIDES) {
      const driver = drivers[side];
      try {
        let plan: LadderPlan;
        if (driver.kind === "snapshot") {
          plan = await driver.plan(structuredClone(session.snapshot), snapshotContext(side));
        } else {
          const recipientContext: LadderRecipientContext = {
            side,
            observationJson: JSON.stringify(session.recipients[side].observation),
            budgetMs: mlBudgetMs,
            clockNs,
            rng: makeRng(side),
          };
          const startedNs = clockNs();
          let timer: ReturnType<typeof setTimeout> | undefined;
          const expired = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new LadderTimeoutError(side)), mlBudgetMs);
          });
          try {
            plan = await Promise.race([driver.plan(recipientContext), expired]);
          } finally {
            if (timer !== undefined) clearTimeout(timer);
          }
          const elapsedMs = Number(clockNs() - startedNs) / 1e6;
          counters[side].scoreCalls += 1;
          timing[side].calls += 1;
          timing[side].totalMs += elapsedMs;
          timing[side].maxMs = Math.max(timing[side].maxMs, elapsedMs);
        }
        if (plan.fallback === true) {
          counters[side].fallbacks += 1;
          usedFallback = true;
        }
        if (probeSides.has(scriptOf(side))) await recordDecision(side, plan, windows);
        plans[side] = validatePlanAgainstParent(
          session.snapshot,
          side,
          session.bank,
          plan.actions,
        ).actions;
      } catch (error) {
        if (error instanceof LadderPlanRejection) {
          counters[side].rejections += 1;
          status = "aborted";
          abort = { side, reason: "admission", window: windows, code: error.code };
          break game;
        }
        if (error instanceof LadderTimeoutError) {
          counters[side].timeouts += 1;
          status = "aborted";
          abort = { side, reason: "timeout", window: windows, code: null };
          break game;
        }
        status = "aborted";
        abort = {
          side,
          reason: "crash",
          window: windows,
          code: String(error).slice(0, 64),
        };
        break game;
      }
    }

    let settled: GameTransition;
    try {
      settled = settleGame(session, plans);
    } catch (error) {
      status = "aborted";
      if (error instanceof GameAdmissionError) {
        counters[error.side].rejections += 1;
        abort = { side: error.side, reason: "admission", window: windows, code: error.code };
      } else {
        abort = { side: "w", reason: "crash", window: windows, code: String(error).slice(0, 64) };
      }
      break;
    }
    session = settled.session;
    windows += 1;
  }

  const historyTailDigest =
    session.history.length > 0 ? session.history[session.history.length - 1]! : null;
  const record: LadderGameRecord = {
    version: "chess-coach.ladder-game.v1",
    recordId: gameId,
    unitId: unit.unitId,
    seedIndex: unit.seed.seedIndex,
    split: unit.seed.split,
    prologueWindows: opening.prologueWindows,
    openingVersion: OPENING_VERSION,
    a: unit.a,
    b: unit.b,
    colourOfA,
    status,
    outcome: status === "finished" ? outcome : null,
    turns: session.snapshot.turn,
    windows,
    abort,
    usedFallback,
    perSide: counters,
    decisions,
    provenance,
    integrity: { historyCount: session.history.length, historyTailDigest },
    timings: {
      w: {
        scoreCalls: timing.w.calls,
        meanScoreMs: timing.w.calls === 0 ? 0 : timing.w.totalMs / timing.w.calls,
        maxScoreMs: timing.w.maxMs,
      },
      b: {
        scoreCalls: timing.b.calls,
        meanScoreMs: timing.b.calls === 0 ? 0 : timing.b.totalMs / timing.b.calls,
        maxScoreMs: timing.b.maxMs,
      },
    },
  };
  return ladderGameShape.parse(record);
}

const driverFor = (config: LadderRunnerConfig, scriptId: LadderScriptId): LadderSideDriver => {
  const driver = config.scripts[scriptId];
  if (!driver || driver.scriptId !== scriptId) {
    throw new Error(`Ladder runner: SCRIPT ${scriptId}`);
  }
  return driver;
};
