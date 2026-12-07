// SPEC: _spec/ladder-gate.puml
import { createHash } from "node:crypto";
import { FEATURE_VERSION } from "@chess-coach/policy";
import { formatScFen, normalizeSnapGas } from "@chess-coach/starchess-core";
import { initializeGame, openGame, settleGame } from "../../contracts/src/game-session";
import type { MatchHistoryGame } from "../src/ladder/match-history";
import { ladderDecisionShape, ladderGameShape } from "../src/ladder/record";
import type { LadderDecision, LadderGameRecord } from "../src/ladder/record";

const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");
export const digest = sha256;

export function matchHistoryFixture(result: MatchHistoryGame["result"] = "win"): MatchHistoryGame {
  let session = initializeGame();
  const scfens = [formatScFen(normalizeSnapGas(session.snapshot))];
  const resolves: MatchHistoryGame["resolves"][number][] = [];
  for (let turn = 0; turn < 2; turn += 1) {
    session = settleGame(openGame(session).session, { w: [], b: [] }).session;
    scfens.push(formatScFen(normalizeSnapGas(session.snapshot)));
    resolves.push({ queue: [] });
  }
  return { playerColor: "w", result, scfens, resolves };
}

export const makeDecision = (overrides: Partial<LadderDecision> = {}): LadderDecision =>
  ladderDecisionShape.parse({
    window: 0,
    side: "w",
    observationDigest: sha256("observation"),
    enumeratedCount: 1,
    enumeratedKeysDigest: sha256("keys"),
    learnerKey: "[]",
    learnerFamily: "pass",
    teacherKey: "[]",
    teacherFamily: "pass",
    teacherRank: 0,
    exactAgreement: true,
    familyAgreement: true,
    ...overrides,
  });

export const makeRecord = (overrides: Partial<LadderGameRecord> = {}): LadderGameRecord =>
  ladderGameShape.parse({
    version: "chess-coach.ladder-game.v1",
    recordId: "ladder:u:0:baseline|candidate:s0:w",
    unitId: "ladder:u:0:baseline|candidate:s0",
    seedIndex: 0,
    split: "heldOut" as const,
    prologueWindows: 0,
    openingVersion: "chess-coach.ladder-opening-v1",
    a: "baseline",
    b: "candidate",
    colourOfA: "w" as const,
    status: "finished" as const,
    outcome: { winner: "w" as const, draw: false },
    turns: 45,
    windows: 45,
    abort: null,
    usedFallback: false,
    perSide: {
      w: { fallbacks: 0, rejections: 0, timeouts: 0, scoreCalls: 0 },
      b: { fallbacks: 0, rejections: 0, timeouts: 0, scoreCalls: 0 },
    },
    decisions: [],
    provenance: {
      enumerationVersion: "chess-coach.enumeration.v1",
      featureVersion: FEATURE_VERSION,
      modelId: "none",
      scorerKind: "none" as const,
      policyMode: "argmax" as const,
    },
    integrity: { historyCount: 2, historyTailDigest: sha256("history") },
    timings: {
      w: { scoreCalls: 0, meanScoreMs: 0, maxScoreMs: 0 },
      b: { scoreCalls: 0, meanScoreMs: 0, maxScoreMs: 0 },
    },
    ...overrides,
  });

/**
 * Deterministic paired-unit sweep: the candidate wins the first
 * `candidateWinUnits` units (both colour halves), the baseline the rest.
 * Record ids mirror the scheduler's format.
 */
export const sweepRecords = (options: {
  baseline: string;
  candidate: string;
  units: number;
  candidateWinUnits: number;
  split?: "train" | "heldOut";
}): LadderGameRecord[] => {
  const [a, b] = [options.baseline, options.candidate].sort() as [string, string];
  const records: LadderGameRecord[] = [];
  for (let unit = 0; unit < options.units; unit += 1) {
    const seedIndex = unit % 8;
    const unitId = `ladder:u:${unit}:${a}|${b}:s${seedIndex}`;
    const candidateWins = unit < options.candidateWinUnits;
    for (const colourOfA of ["w", "b"] as const) {
      const baselineColour = a === options.baseline ? colourOfA : colourOfA === "w" ? "b" : "w";
      const candidateColour = baselineColour === "w" ? "b" : "w";
      const winner = candidateWins ? candidateColour : baselineColour;
      records.push(
        makeRecord({
          a,
          b,
          unitId,
          recordId: `${unitId}:${colourOfA}`,
          seedIndex,
          colourOfA,
          outcome: { winner, draw: false },
          split: options.split ?? "heldOut",
        }),
      );
    }
  }
  return records;
};

export const abortedRecord = (overrides: Partial<LadderGameRecord> = {}): LadderGameRecord =>
  makeRecord({
    status: "aborted" as const,
    outcome: null,
    abort: { side: "b", reason: "admission", window: 3, code: "SC_QUEUE_SHAPE" },
    ...overrides,
  });
