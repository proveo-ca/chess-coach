// SPEC: _spec/ladder-gate.puml
import { mulberry32 } from "@chess-coach/starchess-core";
import { configDigest, pairDiffCi } from "./rating";
import type { LadderGameRecord } from "./record";
import type { LadderScriptId } from "./schedule";
import { LADDER_BOOTSTRAP_SEED } from "./rng";

/**
 * Promotion gates — pass/fail/inconclusive at a PREDECLARED bar.
 */

export type LadderGateKind = "superior" | "non-inferior";

export type LadderGateConfig = {
  baseline: LadderScriptId;
  candidate: LadderScriptId;
  kind: LadderGateKind;
  /** Predeclared Elo bar (superior: +margin; non-inferior: −margin). */
  marginElo: number;
  level?: number;
  /** Minimum units with both colour halves finished; default 20. */
  minFinishedUnits?: number;
  /** Candidate abort-rate ceiling, independent of Elo; default 0.10. */
  maxCandidateAbortRate?: number;
  bootstrap?: number;
  priorGames?: number;
};

type LadderVerdictCore = {
  version: "chess-coach.ladder-gate.v1";
  decision: "pass" | "fail" | "inconclusive";
  reason: string;
  exitCode: 0 | 1 | 2;
  /** The gate's primary statistic (Elo diff for `gate`, agreement rate for `agreementGate`). */
  statistic: number;
  ci: [number, number];
  finishedUnits: number;
  abortRates: { baseline: number; candidate: number };
};

export type LadderGateVerdict = LadderVerdictCore & {
  configEcho: Required<LadderGateConfig> & { configDigest: string };
};

export type LadderAgreementVerdict = LadderVerdictCore & {
  configEcho: Required<AgreementGateConfig> & { configDigest: string };
};

const abortRateOf = (
  records: readonly LadderGameRecord[],
  script: LadderScriptId,
): number => {
  const involved = records.filter((record) => record.a === script || record.b === script);
  const aborted = involved.filter((record) => record.status === "aborted").length;
  // Mirrors the rating entry's default excludeFallbackGames semantics so a
  // gate receipt and a rating table never disagree on the same script.
  const finished = involved.filter(
    (record) => record.status === "finished" && !record.usedFallback,
  ).length;
  return aborted + finished > 0 ? aborted / (aborted + finished) : 0;
};

const verdictOf = (
  config: Required<LadderGateConfig>,
  statistic: number,
  ci: [number, number],
  finishedUnits: number,
  abortRates: { baseline: number; candidate: number },
  insufficient: boolean,
  abortViolation: boolean,
): LadderGateVerdict => {
  const bar = config.kind === "superior" ? config.marginElo : -config.marginElo;
  let decision: LadderGateVerdict["decision"];
  let reason: string;
  if (insufficient) {
    decision = "inconclusive";
    reason = `insufficient finished units (${finishedUnits} < ${config.minFinishedUnits})`;
  } else if (abortViolation) {
    decision = "fail";
    reason = `candidate abort rate ${abortRates.candidate.toFixed(3)} > ${config.maxCandidateAbortRate}`;
  } else if (ci[0] > bar) {
    decision = "pass";
    reason = `CI lower bound ${ci[0].toFixed(2)} > ${bar.toFixed(2)} (predeclared ${config.kind} bar)`;
  } else if (ci[1] <= bar) {
    decision = "fail";
    reason = `CI upper bound ${ci[1].toFixed(2)} <= ${bar.toFixed(2)} (proven below the bar)`;
  } else {
    decision = "inconclusive";
    reason = `CI [${ci[0].toFixed(2)}, ${ci[1].toFixed(2)}] straddles the bar ${bar.toFixed(2)}`;
  }
  const exitCode = decision === "pass" ? 0 : decision === "fail" ? 1 : 2;
  return {
    version: "chess-coach.ladder-gate.v1",
    decision,
    reason,
    exitCode,
    configEcho: { ...config, configDigest: configDigest(config) },
    statistic,
    ci,
    finishedUnits,
    abortRates,
  };
};

export function gate(
  records: readonly LadderGameRecord[],
  config: LadderGateConfig,
): LadderGateVerdict {
  if (!Number.isFinite(config.marginElo) || config.marginElo < 0) {
    throw new Error("Ladder gate: MARGIN");
  }
  if (config.baseline === config.candidate) throw new Error("Ladder gate: SAME_SCRIPT");
  const level = config.level ?? 0.95;
  const bootstrap = config.bootstrap ?? 2000;
  const priorGames = config.priorGames ?? 0.5;
  const minFinishedUnits = config.minFinishedUnits ?? 20;
  const maxCandidateAbortRate = config.maxCandidateAbortRate ?? 0.10;
  if (!(level > 0 && level < 1)) throw new Error("Ladder gate: LEVEL");
  if (!Number.isSafeInteger(bootstrap) || bootstrap < 1) throw new Error("Ladder gate: BOOTSTRAP");
  if (!Number.isSafeInteger(minFinishedUnits) || minFinishedUnits < 1) {
    throw new Error("Ladder gate: MIN_UNITS");
  }
  if (!(maxCandidateAbortRate >= 0 && maxCandidateAbortRate <= 1)) {
    throw new Error("Ladder gate: MAX_ABORT");
  }
  const echo: Required<LadderGateConfig> = {
    baseline: config.baseline,
    candidate: config.candidate,
    kind: config.kind,
    marginElo: config.marginElo,
    level,
    bootstrap,
    minFinishedUnits,
    maxCandidateAbortRate,
    priorGames,
  };
  const pairRecords = records.filter(
    (record) =>
      (record.a === config.baseline && record.b === config.candidate) ||
      (record.a === config.candidate && record.b === config.baseline),
  );
  const diff = pairDiffCi(pairRecords, config.baseline, config.candidate, {
    level,
    bootstrap,
    priorGames,
  });
  const abortRates = {
    baseline: abortRateOf(pairRecords, config.baseline),
    candidate: abortRateOf(pairRecords, config.candidate),
  };
  return verdictOf(
    echo,
    diff.eloDiff,
    diff.ci,
    diff.finishedUnits,
    abortRates,
    diff.finishedUnits < minFinishedUnits,
    abortRates.candidate > maxCandidateAbortRate,
  );
}

export type AgreementGateConfig = {
  candidate: LadderScriptId;
  /** Predeclared exact-agreement bar. */
  threshold: number;
  level?: number;
  /** Minimum decision windows; default 200. */
  minWindows?: number;
  split?: "train" | "heldOut" | "all";
  bootstrap?: number;
};

const agreementWindows = (
  records: readonly LadderGameRecord[],
  config: Required<AgreementGateConfig>,
): { windows: number; exact: number; games: LadderGameRecord[] } => {
  const games: LadderGameRecord[] = [];
  let windows = 0;
  let exact = 0;
  for (const record of records) {
    if (config.split !== "all" && record.split !== config.split) continue;
    const candidateDecisions = record.decisions.filter(
      (decision) => scriptSeat(record, decision.side) === config.candidate,
    );
    if (candidateDecisions.length === 0) continue;
    games.push(record);
    windows += candidateDecisions.length;
    exact += candidateDecisions.filter((decision) => decision.exactAgreement).length;
  }
  return { windows, exact, games };
};

const scriptSeat = (record: LadderGameRecord, side: "w" | "b"): LadderScriptId =>
  side === record.colourOfA ? record.a : record.b;

export function agreementGate(
  records: readonly LadderGameRecord[],
  config: AgreementGateConfig,
): LadderAgreementVerdict {
  if (!(config.threshold >= 0 && config.threshold <= 1)) {
    throw new Error("Agreement gate: THRESHOLD");
  }
  const level = config.level ?? 0.95;
  const bootstrap = config.bootstrap ?? 2000;
  const minWindows = config.minWindows ?? 200;
  const split = config.split ?? "heldOut";
  if (!(level > 0 && level < 1)) throw new Error("Agreement gate: LEVEL");
  if (!Number.isSafeInteger(bootstrap) || bootstrap < 1) {
    throw new Error("Agreement gate: BOOTSTRAP");
  }
  if (!Number.isSafeInteger(minWindows) || minWindows < 1) {
    throw new Error("Agreement gate: MIN_WINDOWS");
  }
  const echo = {
    candidate: config.candidate,
    threshold: config.threshold,
    level,
    minWindows,
    split,
    bootstrap,
  } satisfies Required<AgreementGateConfig>;
  const { windows, exact, games } = agreementWindows(records, echo);
  const statistic = windows > 0 ? exact / windows : 0;

  const rng = mulberry32(LADDER_BOOTSTRAP_SEED);
  const samples: number[] = [];
  for (let iteration = 0; iteration < bootstrap && games.length > 0; iteration += 1) {
    let sampledWindows = 0;
    let sampledExact = 0;
    for (let index = 0; index < games.length; index += 1) {
      const game = games[Math.min(games.length - 1, Math.floor(rng() * games.length))]!;
      const decisions = game.decisions.filter(
        (decision) => scriptSeat(game, decision.side) === config.candidate,
      );
      sampledWindows += decisions.length;
      sampledExact += decisions.filter((decision) => decision.exactAgreement).length;
    }
    if (sampledWindows > 0) samples.push(sampledExact / sampledWindows);
  }
  const sorted = [...samples].sort((x, y) => x - y);
  const alpha = (1 - level) / 2;
  const low = sorted[Math.min(sorted.length - 1, Math.floor(alpha * sorted.length))] ?? 0;
  const high =
    sorted[Math.min(sorted.length - 1, Math.max(Math.ceil((1 - alpha) * sorted.length) - 1, 0))] ?? 0;

  let decision: LadderGateVerdict["decision"];
  let reason: string;
  if (windows < minWindows) {
    decision = "inconclusive";
    reason = `insufficient decision windows (${windows} < ${minWindows})`;
  } else if (low >= config.threshold) {
    decision = "pass";
    reason = `agreement CI lower bound ${low.toFixed(3)} >= ${config.threshold}`;
  } else if (high < config.threshold) {
    decision = "fail";
    reason = `agreement CI upper bound ${high.toFixed(3)} < ${config.threshold}`;
  } else {
    decision = "inconclusive";
    reason = `agreement CI [${low.toFixed(3)}, ${high.toFixed(3)}] straddles ${config.threshold}`;
  }
  return {
    version: "chess-coach.ladder-gate.v1",
    decision,
    reason,
    exitCode: decision === "pass" ? 0 : decision === "fail" ? 1 : 2,
    configEcho: { ...echo, configDigest: configDigest(echo) },
    statistic,
    ci: [low, high],
    // `finishedUnits` counts decision-carrying GAMES (not paired units); the
    // agreement contract has no baseline script, so that rate stays 0.
    finishedUnits: games.length,
    abortRates: { baseline: 0, candidate: abortRateOf(records, config.candidate) },
  };
}
