// SPEC: _spec/ladder-gate.puml
import { createHash } from "node:crypto";
import { mulberry32 } from "@chess-coach/starchess-core";
import type { LadderGameRecord } from "./record";
import type { LadderScriptId } from "./schedule";
import { LADDER_BOOTSTRAP_SEED } from "./rng";

/**
 * Ladder rating — Bradley–Terry (Zermelo MM) over finished games.
 */

export type LadderRatingEntry = {
  script: LadderScriptId;
  elo: number;
  ci: [number, number];
  games: number;
  wins: number;
  losses: number;
  draws: number;
  aborted: number;
  abortRate: number;
  fallbacks: number;
};

export type LadderRating = {
  version: "chess-coach.ladder-rating.v1";
  level: number;
  bootstrap: number;
  priorGames: number;
  anchor: LadderScriptId | null;
  entries: readonly LadderRatingEntry[];
  excluded: { abortedGames: number; fallbackGames: number };
};

export type RatingOptions = {
  /** Two-sided level; default 0.95. */
  level?: number;
  /** Bootstrap iterations; default 2000. */
  bootstrap?: number;
  /** Virtual prior draws per pair; default 0.5. */
  priorGames?: number;
  /** Elo zero point; rating differences are anchor-invariant. */
  anchor?: LadderScriptId | null;
  /** Exclude games that used a smoke fallback; default true. */
  excludeFallbackGames?: boolean;
};

type PairStats = {
  a: LadderScriptId;
  b: LadderScriptId;
  winsA: number;
  winsB: number;
  draws: number;
  games: number;
};

type PairUnit = { unitId: string; records: [LadderGameRecord, LadderGameRecord] };

const byUnitId = (a: PairUnit, b: PairUnit): number =>
  a.unitId < b.unitId ? -1 : a.unitId > b.unitId ? 1 : 0;

const pairKey = (a: LadderScriptId, b: LadderScriptId): string => `${a}|${b}`;

const scriptOfRecord = (record: LadderGameRecord, side: "w" | "b"): LadderScriptId =>
  side === record.colourOfA ? record.a : record.b;

const eligibleRecord = (record: LadderGameRecord, excludeFallbackGames: boolean): boolean =>
  record.status === "finished" && (!excludeFallbackGames || !record.usedFallback);

/** Aggregate finished records into unordered pair stats (self-pairs skipped: they carry no comparative information). */
const aggregatePairs = (records: readonly LadderGameRecord[]): PairStats[] => {
  const pairs = new Map<string, PairStats>();
  for (const record of records) {
    if (record.a === record.b) continue;
    const [a, b] = [record.a, record.b].sort() as [LadderScriptId, LadderScriptId];
    const key = pairKey(a, b);
    let pair = pairs.get(key);
    if (!pair) {
      pair = { a, b, winsA: 0, winsB: 0, draws: 0, games: 0 };
      pairs.set(key, pair);
    }
    pair.games += 1;
    const winner = record.outcome?.winner ?? null;
    if (winner === null) pair.draws += 1;
    else if (scriptOfRecord(record, winner) === a) pair.winsA += 1;
    else pair.winsB += 1;
  }
  return [...pairs.values()];
};

/** Zermelo MM fit: θ_i = (wins_i + ½·draws_i + ½·prior) / Σ_j n_ij/(θ_i+θ_j). */
const fitTheta = (
  pairs: readonly PairStats[],
  scripts: readonly LadderScriptId[],
  priorGames: number,
): Map<LadderScriptId, number> => {
  let theta = new Map<LadderScriptId, number>(scripts.map((script) => [script, 1]));
  for (let pass = 0; pass < 512; pass += 1) {
    const next = new Map<LadderScriptId, number>();
    let maxDelta = 0;
    for (const script of scripts) {
      let wins = 0;
      let denominator = 0;
      for (const pair of pairs) {
        if (pair.a === script) {
          wins += pair.winsA + 0.5 * pair.draws + 0.5 * priorGames;
          denominator += (pair.games + priorGames) / (theta.get(script)! + theta.get(pair.b)!)!;
        } else if (pair.b === script) {
          wins += pair.winsB + 0.5 * pair.draws + 0.5 * priorGames;
          denominator += (pair.games + priorGames) / (theta.get(script)! + theta.get(pair.a)!)!;
        }
      }
      const value = denominator > 0 ? wins / denominator : 1;
      next.set(script, value);
      maxDelta = Math.max(maxDelta, Math.abs(value - theta.get(script)!));
    }
    theta = next;
    if (maxDelta < 1e-6) break;
  }
  return theta;
};

const eloOf = (theta: number): number => 400 * Math.log10(Math.max(theta, Number.MIN_VALUE));

/** Group finished records into two-half units per unordered pair. */
const groupUnits = (records: readonly LadderGameRecord[]): Map<string, PairUnit[]> => {
  const byUnit = new Map<string, LadderGameRecord[]>();
  for (const record of records) byUnit.set(record.unitId, [...(byUnit.get(record.unitId) ?? []), record]);
  const byPair = new Map<string, PairUnit[]>();
  for (const recordsOfUnit of byUnit.values()) {
    if (recordsOfUnit.length !== 2) continue;
    const [first, second] = recordsOfUnit as [LadderGameRecord, LadderGameRecord];
    if (first.status !== "finished" || second.status !== "finished") continue;
    const key = pairKey(...([first.a, first.b].sort() as [LadderScriptId, LadderScriptId]));
    const units = byPair.get(key) ?? [];
    units.push({ unitId: first.unitId, records: [first, second] });
    byPair.set(key, units);
  }
  return byPair;
};

/** Deterministic stratified bootstrap over paired units; returns per-script Elo samples. */
const bootstrapEloSamples = (
  unitsByPair: Map<string, PairUnit[]>,
  scripts: readonly LadderScriptId[],
  priorGames: number,
  iterations: number,
): Map<LadderScriptId, number[]> => {
  const rng = mulberry32(LADDER_BOOTSTRAP_SEED);
  const samples = new Map<LadderScriptId, number[]>(scripts.map((script) => [script, []]));
  const pairKeys = [...unitsByPair.keys()].sort();
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const sampled: LadderGameRecord[] = [];
    for (const key of pairKeys) {
      const units = [...unitsByPair.get(key)!].sort(byUnitId);
      for (let index = 0; index < units.length; index += 1) {
        const unit = units[Math.min(units.length - 1, Math.floor(rng() * units.length))]!;
        sampled.push(...unit.records);
      }
    }
    const theta = fitTheta(aggregatePairs(sampled), scripts, priorGames);
    for (const script of scripts) samples.get(script)!.push(eloOf(theta.get(script) ?? 1));
  }
  return samples;
};

const percentileCi = (values: readonly number[], level: number): [number, number] => {
  if (values.length === 0) return [0, 0];
  const sorted = [...values].sort((x, y) => x - y);
  const alpha = (1 - level) / 2;
  const low = sorted[Math.min(sorted.length - 1, Math.floor(alpha * sorted.length))]!;
  const high = sorted[Math.min(sorted.length - 1, Math.max(Math.ceil((1 - alpha) * sorted.length) - 1, 0))]!;
  return [low, high];
};

const validateOptions = (options: RatingOptions): Required<RatingOptions> => {
  const level = options.level ?? 0.95;
  const bootstrap = options.bootstrap ?? 2000;
  const priorGames = options.priorGames ?? 0.5;
  const anchor = options.anchor ?? null;
  const excludeFallbackGames = options.excludeFallbackGames ?? true;
  if (!(level > 0 && level < 1)) throw new Error("Ladder rating: LEVEL");
  if (!Number.isSafeInteger(bootstrap) || bootstrap < 1) throw new Error("Ladder rating: BOOTSTRAP");
  if (!Number.isFinite(priorGames) || priorGames < 0) throw new Error("Ladder rating: PRIOR");
  return { level, bootstrap, priorGames, anchor, excludeFallbackGames };
};

export function rate(
  records: readonly LadderGameRecord[],
  options: RatingOptions = {},
): LadderRating {
  const settings = validateOptions(options);
  const scripts = [...new Set(records.flatMap((record) => [record.a, record.b]))].sort();
  const abortedGames = records.filter((record) => record.status === "aborted").length;
  const fallbackGames = records.filter((record) => record.usedFallback).length;
  const eligible = records.filter((record) =>
    eligibleRecord(record, settings.excludeFallbackGames),
  );
  const pairs = aggregatePairs(eligible);
  const theta = fitTheta(pairs, scripts, settings.priorGames);
  const rawElo = new Map<LadderScriptId, number>(
    scripts.map((script) => [script, eloOf(theta.get(script) ?? 1)]),
  );
  const anchorOffset = settings.anchor ? rawElo.get(settings.anchor) ?? 0 : 0;
  const samples = bootstrapEloSamples(
    groupUnits(eligible),
    scripts,
    settings.priorGames,
    settings.bootstrap,
  );

  const entries: LadderRatingEntry[] = scripts.map((script) => {
    const involved = records.filter((record) => record.a === script || record.b === script);
    const finished = involved.filter((record) =>
      eligibleRecord(record, settings.excludeFallbackGames),
    );
    let wins = 0;
    let losses = 0;
    let draws = 0;
    for (const record of finished) {
      const winner = record.outcome?.winner ?? null;
      if (winner === null) draws += 1;
      else if (scriptOfRecord(record, winner) === script) wins += 1;
      else losses += 1;
    }
    const aborted = involved.filter((record) => record.status === "aborted").length;
    const fallbacks = involved.filter((record) => record.usedFallback).length;
    const [low, high] = percentileCi(samples.get(script)!, settings.level);
    return {
      script,
      elo: rawElo.get(script)! - anchorOffset,
      ci: [low - anchorOffset, high - anchorOffset],
      games: finished.length,
      wins,
      losses,
      draws,
      aborted,
      abortRate: aborted + finished.length > 0 ? aborted / (aborted + finished.length) : 0,
      fallbacks,
    };
  });
  entries.sort((x, y) => y.elo - x.elo || (x.script < y.script ? -1 : 1));
  return {
    version: "chess-coach.ladder-rating.v1",
    level: settings.level,
    bootstrap: settings.bootstrap,
    priorGames: settings.priorGames,
    anchor: settings.anchor,
    entries,
    excluded: { abortedGames, fallbackGames },
  };
}

export type PairDiff = {
  /** candidate Elo − baseline Elo from the Bradley–Terry fit. */
  eloDiff: number;
  /** Percentile CI of the PAIRED bootstrap diff (same fixed seed as rate()). */
  ci: [number, number];
  /** Units of this pair with BOTH colour halves finished. */
  finishedUnits: number;
};

/** Pairwise Elo difference with a paired-unit bootstrap CI — the gate's statistic. */
export function pairDiffCi(
  records: readonly LadderGameRecord[],
  baseline: LadderScriptId,
  candidate: LadderScriptId,
  options: RatingOptions = {},
): PairDiff {
  if (baseline === candidate) throw new Error("Ladder rating: SAME_SCRIPT");
  const settings = validateOptions(options);
  const pairRecords = records.filter(
    (record) =>
      (record.a === baseline && record.b === candidate) ||
      (record.a === candidate && record.b === baseline),
  );
  const eligible = pairRecords.filter((record) =>
    eligibleRecord(record, settings.excludeFallbackGames),
  );
  const scripts = [baseline, candidate].sort() as [LadderScriptId, LadderScriptId];
  const pairs = aggregatePairs(eligible);
  const theta = fitTheta(pairs, scripts, settings.priorGames);
  const eloDiff =
    eloOf(theta.get(candidate) ?? 1) - eloOf(theta.get(baseline) ?? 1);
  const unitsByPair = groupUnits(eligible);
  const units = [...unitsByPair.values()].flat().sort(byUnitId);
  const iterations = Math.max(1, settings.bootstrap);
  const rng = mulberry32(LADDER_BOOTSTRAP_SEED);
  const diffs: number[] = [];
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const sampled: LadderGameRecord[] = [];
    for (let index = 0; index < units.length; index += 1) {
      const unit = units[Math.min(units.length - 1, Math.floor(rng() * units.length))]!;
      sampled.push(...unit.records);
    }
    if (sampled.length === 0) continue;
    const sampleTheta = fitTheta(aggregatePairs(sampled), scripts, settings.priorGames);
    diffs.push(
      eloOf(sampleTheta.get(candidate) ?? 1) - eloOf(sampleTheta.get(baseline) ?? 1),
    );
  }
  return { eloDiff, ci: percentileCi(diffs, settings.level), finishedUnits: units.length };
}

/** Digest helper shared with the gate so predeclaration is auditable. */
export const configDigest = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
