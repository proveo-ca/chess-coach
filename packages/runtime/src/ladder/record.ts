// SPEC: _spec/ladder-runtime.puml
import { z } from "zod";
import { ENUMERATION_VERSION } from "@chess-coach/policy";
import { EXPERIMENT_OPENING_VERSION, OPENING_VERSION } from "./openings";

const digest = z.string().regex(/^[a-f0-9]{64}$/);

/**
 * Ladder game record — the rating gate's only input.
 */

export const ladderDecisionShape = z.strictObject({
  window: z.int().min(0).max(127),
  side: z.enum(["w", "b"]),
  observationDigest: digest,
  enumeratedCount: z.int().min(1).max(512),
  /** v2 action-space injection: injected rows the ML seat appended this window. */
  injectedCount: z.int().min(0).max(1).optional(),
  enumeratedKeysDigest: digest,
  learnerKey: z.string().min(2).max(4096).nullable(),
  learnerFamily: z.string().min(1).max(256).nullable(),
  teacherKey: z.string().min(2).max(4096).nullable(),
  teacherFamily: z.string().min(1).max(256),
  /** Teacher plan's index in the enumerated candidate keys; null = not covered. */
  teacherRank: z.int().min(0).max(511).nullable(),
  exactAgreement: z.boolean(),
  familyAgreement: z.boolean(),
});
export type LadderDecision = z.infer<typeof ladderDecisionShape>;

const perSideShape = z.strictObject({
  fallbacks: z.int().min(0),
  rejections: z.int().min(0),
  timeouts: z.int().min(0),
  scoreCalls: z.int().min(0),
});

const timingShape = z.strictObject({
  scoreCalls: z.int().min(0),
  meanScoreMs: z.number().min(0),
  maxScoreMs: z.number().min(0),
});

export const ladderGameShape = z
  .strictObject({
    version: z.literal("chess-coach.ladder-game.v1"),
    recordId: z.string().min(6).max(128),
    unitId: z.string().min(6).max(128),
    seedIndex: z.int().min(0),
    split: z.enum(["train", "heldOut"]),
    prologueWindows: z.int().min(0).max(6),
    openingVersion: z.enum([OPENING_VERSION, EXPERIMENT_OPENING_VERSION]),
    a: z.string().min(1).max(64),
    b: z.string().min(1).max(64),
    colourOfA: z.enum(["w", "b"]),
    status: z.enum(["finished", "aborted"]),
    outcome: z
      .strictObject({ winner: z.enum(["w", "b"]).nullable(), draw: z.boolean() })
      .nullable(),
    turns: z.int().min(0).max(45),
    windows: z.int().min(0).max(64),
    abort: z
      .strictObject({
        side: z.enum(["w", "b"]),
        reason: z.enum(["timeout", "admission", "crash", "progress-cap"]),
        window: z.int().min(0).max(64),
        code: z.string().max(64).nullable(),
      })
      .nullable(),
    usedFallback: z.boolean(),
    perSide: z.strictObject({ w: perSideShape, b: perSideShape }),
    decisions: z.array(ladderDecisionShape).max(128),
    provenance: z.strictObject({
      enumerationVersion: z.literal(ENUMERATION_VERSION),
      featureVersion: z.string().min(1).max(64),
      modelId: z.string().min(1).max(64),
      scorerKind: z.enum(["none", "synthetic", "native"]),
      policyMode: z.enum(["argmax", "sample"]),
      /** v2 action-space policy of this record's ML seats. Absent on frozen v1 records. */
      actionSet: z.enum(["enumerated", "enumerated+injected"]).optional(),
    }),
    integrity: z.strictObject({
      historyCount: z.int().min(0).max(91),
      historyTailDigest: digest.nullable(),
    }),
    timings: z.strictObject({ w: timingShape, b: timingShape }),
  })
  .refine((record) => (record.status === "finished") === (record.outcome !== null), {
    message: "outcome/status mismatch",
  })
  .refine((record) => (record.status === "aborted") === (record.abort !== null), {
    message: "abort/status mismatch",
  });

export type LadderGameRecord = z.infer<typeof ladderGameShape>;

/** Strict decode of one record's JSON text. */
export function decodeLadderGame(json: string): LadderGameRecord {
  return ladderGameShape.parse(JSON.parse(json));
}

/** Record minus `timings` — the rerun-equality comparison core. */
export function deterministicCore(record: LadderGameRecord): unknown {
  const { timings: _timings, ...core } = record;
  return core;
}
