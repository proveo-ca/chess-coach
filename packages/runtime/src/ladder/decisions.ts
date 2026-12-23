// SPEC: _spec/ladder-gate.puml
import type { LadderGameRecord } from "./record";
import type { LadderScriptId } from "./schedule";

/**
 * Decision-log summaries — the behaviour-cloning evaluation view.
 */

export type DecisionSummary = {
  windows: number;
  teacherNullWindows: number;
  exactAgreementRate: number;
  familyAgreementRate: number;
  coverageWithinDecisions: number;
  split: "train" | "heldOut" | "all";
};

export type DecisionSummaryOptions = {
  script?: LadderScriptId;
  split?: "train" | "heldOut" | "all";
};

const seatScript = (record: LadderGameRecord, side: "w" | "b"): LadderScriptId =>
  side === record.colourOfA ? record.a : record.b;

export function summarizeDecisions(
  records: readonly LadderGameRecord[],
  options: DecisionSummaryOptions = {},
): DecisionSummary {
  const split = options.split ?? "all";
  let windows = 0;
  let teacherNull = 0;
  let exact = 0;
  let family = 0;
  let covered = 0;
  for (const record of records) {
    if (split !== "all" && record.split !== split) continue;
    for (const decision of record.decisions) {
      if (options.script !== undefined && seatScript(record, decision.side) !== options.script) {
        continue;
      }
      windows += 1;
      if (decision.teacherKey === null) teacherNull += 1;
      if (decision.exactAgreement) exact += 1;
      if (decision.familyAgreement) family += 1;
      if (decision.teacherRank !== null) covered += 1;
    }
  }
  return {
    windows,
    teacherNullWindows: teacherNull,
    exactAgreementRate: windows === 0 ? 0 : exact / windows,
    familyAgreementRate: windows === 0 ? 0 : family / windows,
    coverageWithinDecisions: windows === 0 ? 0 : covered / windows,
    split,
  };
}
