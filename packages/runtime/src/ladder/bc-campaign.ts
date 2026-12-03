// SPEC: _spec/learning-runtime.puml, _spec/ladder-gate.puml
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ScActionInput } from "@chess-coach/starchess-core/engine";
import { specialGasCost, UNIT_COST } from "@chess-coach/starchess-core/engine";
import type { ScoreRequest } from "@chess-coach/contracts";
import { encodeScoreRequestChecked } from "@chess-coach/contracts";
import { ENUMERATION_VERSION, FEATURE_VERSION, FEATURES, encodeFeatures, enumerateCandidates } from "@chess-coach/policy";
import { decisionJournalShape } from "../../../contracts/src/episode";
import type { DecisionJournal } from "../../../contracts/src/episode";
import { openGame, settleGame } from "../../../contracts/src/game-session";
import { GameAdmissionError } from "../../../contracts/src/game-session";
import type { GameSession } from "../../../contracts/src/game-session";
import { NativeLearner } from "../native-learner";
import { ProcessTransport } from "../process-transport";
import { distribution, selectedIndex } from "../policy-session";
import { drawStream } from "../rng";
import { CheckpointScorer } from "./checkpoint-port";
import { agreementGate, gate } from "./gate";
import type { LadderAgreementVerdict, LadderGateVerdict } from "./gate";
import { mlScript } from "./ml-script";
import { NAIVE_SCRIPT_ID, STRATEGIC_SCRIPT_ID, naiveDriver, strategicDriver } from "./strategic-script";
import type { LadderSideDriver } from "./drivers";
import { LadderPlanRejection, validatePlanAgainstParent } from "./drivers";
import { openingForSeed } from "./openings";
import { planKey } from "./plan-key";
import { rate } from "./rating";
import type { LadderRating } from "./rating";
import { runSchedule } from "./runner";
import type { LadderGameRecord } from "./runner";
import { deriveLadderStream } from "./rng";
import { schedule } from "./schedule";
import type { LadderScriptId } from "./schedule";
import { harvestMatchHistoryWinners } from "./match-history";
import type { MatchHistoryGame, MatchHistoryWinnerReport } from "./match-history";
import { MATCH_HISTORY_SEED_BASE } from "./match-history";

export const BC_CAMPAIGN_VERSION = "chess-coach.bc-campaign.v1";
/** Train seed indexes start here; held-out evaluation uses 0..n-1 — disjoint by construction. */
export const BC_TRAIN_SEED_FLOOR = 100;
export const BC_SCRIPT_ID = "policy-bc-argmax";
export const BC_INJECTED_SCRIPT_ID = "policy-bc-argmax-injected";
export const BC_LABEL_SOURCE = "teacher-committed-plan";
/** Mirrors `pub const LEARNING_RATE` in crates/learning/src/episode.rs (pin-tested). */
export const BC_LEARNING_RATE = 0.05;

const sha256 = (value: string | Uint8Array): string => createHash("sha256").update(value).digest("hex");
const writeJson = (path: string, value: unknown): void => {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
};

export type BcWindow = {
  seedIndex: number;
  unit: number;
  window: number;
  side: "w" | "b";
  observationJson: string;
  teacherActions: readonly ScActionInput[];
  teacherKey: string;
  /** Index of the committed plan in the enumerated set; null = not covered (skipped as a label). */
  teacherRank: number | null;
};

export type BcCorpusReport = {
  version: "chess-coach.bc-corpus.v1";
  labelSource: typeof BC_LABEL_SOURCE;
  games: number;
  /** Games dropped mid-harvest by an admission failure (teacher plan or settle) — skipped like the runner aborts one game, receipted here. */
  skippedGames: number;
  windows: number;
  coveredWindows: number;
  notCoveredWindows: number;
  wallMs: number;
};

/**
 * Harvest strategic-vs-strategic training windows: the fogged observation a
 * seat actually saw, plus the teacher's committed plan and its rank in that
 * observation's enumerated action set. No snapshot, bank or belief state is
 * retained — the BC features come from the observation alone.
 */
export async function harvestBcWindows(options: {
  seeds: readonly number[];
  units: number;
  maxWindows?: number;
}): Promise<{ windows: readonly BcWindow[]; report: BcCorpusReport }> {
  if (!Array.isArray(options.seeds) || options.seeds.length === 0) throw new Error("Bc harvest: SEEDS");
  if (new Set(options.seeds).size !== options.seeds.length) throw new Error("Bc harvest: SEED_DUPLICATE");
  for (const seedIndex of options.seeds) {
    if (!Number.isSafeInteger(seedIndex) || seedIndex < BC_TRAIN_SEED_FLOOR) {
      throw new Error(`Bc harvest: TRAIN_SEED ${seedIndex} < floor ${BC_TRAIN_SEED_FLOOR}`);
    }
  }
  if (!Number.isSafeInteger(options.units) || options.units < 1) throw new Error("Bc harvest: UNITS");
  const maxWindows = options.maxWindows ?? 45;
  if (!Number.isSafeInteger(maxWindows) || maxWindows < 1 || maxWindows > 64) throw new Error("Bc harvest: MAX_WINDOWS");
  if (strategicDriver.kind !== "snapshot") throw new Error("Bc harvest: TEACHER_DRIVER");

  const startedMs = Date.now();
  const windows: BcWindow[] = [];
  let coveredWindows = 0;
  let notCoveredWindows = 0;
  let games = 0;
  let skippedGames = 0;

  for (const seedIndex of options.seeds) {
    for (let unit = 0; unit < options.units; unit += 1) {
      const opening = openingForSeed(seedIndex);
      let session: GameSession = opening.session;
      const gameId = `bc-train:${seedIndex}:${unit}`;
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
      games += 1;
      const gameWindows: BcWindow[] = [];
      let windowOrdinal = 0;
      try {
        while (session.phase !== "terminal" && windowOrdinal < maxWindows) {
          const opened = openGame(session);
          session = opened.session;
          if (session.phase === "terminal") break;
          const plans: { w: readonly ScActionInput[]; b: readonly ScActionInput[] } = { w: [], b: [] };
          const bank = structuredClone(session.bank);
          for (const side of ["w", "b"] as const) {
            const result = await strategicDriver.plan(structuredClone(session.snapshot), {
              side,
              storedFor: bank[side],
              bank,
              kvs: session.beliefs.kvs.perSide[side],
              ccIntel: session.beliefs.ccIntel.perSide[side],
              runnerMemory: session.beliefs.runner.perSide[side],
              attackerMemory: session.beliefs.attacker.perSide[side],
              movetimeMs: 0,
              rng: makeRng(side),
            });
            const committed = validatePlanAgainstParent(session.snapshot, side, bank, result.actions).actions;
            const observationJson = JSON.stringify(session.recipients[side].observation);
            const keys = enumerateCandidates(observationJson).candidates.map((candidate) => planKey(candidate.actions));
            const teacherKey = planKey(committed);
            const rank = keys.indexOf(teacherKey);
            if (rank === -1) notCoveredWindows += 1;
            else coveredWindows += 1;
            gameWindows.push({ seedIndex, unit, window: windowOrdinal, side, observationJson, teacherActions: committed, teacherKey, teacherRank: rank === -1 ? null : rank });
            plans[side] = committed;
          }
          session = settleGame(session, plans).session;
          windowOrdinal += 1;
        }
      } catch (error) {
        // Same tolerance as the runner: an admission failure kills ONE game,
        // receipted — never the campaign. (With the engine-gated teacher
        // commit this should stay at zero; the guard is defense in depth.)
        if (!(error instanceof LadderPlanRejection) && !(error instanceof GameAdmissionError)) throw error;
        skippedGames += 1;
      }
      windows.push(...gameWindows);
    }
  }

  return {
    windows,
    report: {
      version: "chess-coach.bc-corpus.v1",
      labelSource: BC_LABEL_SOURCE,
      games,
      skippedGames,
      windows: windows.length,
      coveredWindows,
      notCoveredWindows,
      wallMs: Date.now() - startedMs,
    },
  };
}

export type BcEpisodeSlice = {
  episodeIndex: number;
  seedIndex: number;
  unit: number;
  windows: readonly BcWindow[];
  overflow: number;
};

/** One episode per non-empty harvested game, covered windows only, deterministic order. */
export function groupBcEpisodes(
  windows: readonly BcWindow[],
  cap: number,
  episodeCap?: number,
): { slices: readonly BcEpisodeSlice[]; skippedEmptyGames: number } {
  if (!Number.isSafeInteger(cap) || cap < 1 || cap > 64) throw new Error("Bc episodes: CAP");
  if (episodeCap !== undefined && (!Number.isSafeInteger(episodeCap) || episodeCap < 1 || episodeCap > 512)) throw new Error("Bc episodes: EPISODE_CAP");
  const covered = windows.filter((window) => window.teacherRank !== null);
  const games = new Map<string, BcWindow[]>();
  const seen: string[] = [];
  for (const window of windows) {
    const key = `${window.seedIndex}:${window.unit}`;
    if (!seen.includes(key)) seen.push(key);
  }
  let skippedEmptyGames = 0;
  for (const key of seen) {
    const owned = covered.filter((window) => `${window.seedIndex}:${window.unit}` === key);
    if (owned.length === 0) skippedEmptyGames += 1;
    else games.set(key, owned);
  }
  const slices: BcEpisodeSlice[] = [];
  // Operator directive (2026-12-03): the winner post-reference MUST be
  // trained. Its games carry seedIndex >= MATCH_HISTORY_SEED_BASE, so a plain
  // ascending sort would push every winner game past the episode cap whenever
  // episodes <= train seeds. Post-reference games therefore take priority;
  // self-play games fill the remaining slots. Deterministic within each group.
  for (const [key, owned] of [...games.entries()].sort((a, b) => {
    const [seedA, unitA] = a[0].split(":").map(Number) as [number, number];
    const [seedB, unitB] = b[0].split(":").map(Number) as [number, number];
    const refA = seedA >= MATCH_HISTORY_SEED_BASE ? 0 : 1;
    const refB = seedB >= MATCH_HISTORY_SEED_BASE ? 0 : 1;
    return refA - refB || seedA - seedB || unitA - unitB || (a[0] < b[0] ? -1 : 1);
  })) {
    const [seedIndex, unit] = key.split(":").map(Number) as [number, number];
    slices.push({ episodeIndex: slices.length, seedIndex, unit, windows: owned.slice(0, cap), overflow: Math.max(0, owned.length - cap) });
  }
  return { slices: slices.slice(0, episodeCap ?? slices.length), skippedEmptyGames };
}

export type BcRequestPlan = {
  request: ScoreRequest;
  features: ReturnType<typeof encodeFeatures>;
  keys: readonly string[];
};

/** The score request for one BC window — built before the logits exist. */
export function planBcDecision(options: {
  window: BcWindow;
  episodeIndex: number;
  ordinal: number;
  modelId: string;
}): BcRequestPlan {
  const candidates = enumerateCandidates(options.window.observationJson).candidates;
  const keys = candidates.map((candidate) => planKey(candidate.actions));
  const features = encodeFeatures(
    options.window.observationJson,
    candidates.map((candidate) => JSON.stringify(candidate)),
  );
  const permitId = `bc:${options.episodeIndex}:${options.ordinal}:${options.window.side}`;
  const request: ScoreRequest = {
    version: "chess-coach.inference.v2",
    featureVersion: features.featureVersion,
    requestId: permitId,
    modelId: options.modelId,
    rows: features.rows,
    values: Array.from(features.values),
  };
  return { request, features, keys };
}

export type BcDecision = {
  journal: DecisionJournal;
  digest: string;
  features: ReturnType<typeof encodeFeatures>;
  request: ScoreRequest;
};

/**
 * One supervised decision: the teacher's committed plan as a true sampled
 * event. `uniform` is the midpoint of the teacher row's CDF interval under
 * the frozen distribution — every journal field is a fact, not a
 * reconstruction; `samplingBefore = samplingAfter` marks that no draw
 * occurred. The frozen learning channel's acknowledge cap (selected ≤ 511)
 * is why only already-covered windows are labels.
 */
export function buildBcDecision(options: {
  window: BcWindow;
  episodeIndex: number;
  ordinal: number;
  modelId: string;
  logits: readonly number[];
  plan: BcRequestPlan;
}): BcDecision {
  const { window, plan } = options;
  if (window.teacherRank === null) throw new Error("Bc decision: NOT_COVERED");
  const rank = plan.keys.indexOf(window.teacherKey);
  if (rank !== window.teacherRank) throw new Error("Bc decision: RANK_DRIFT");
  if (options.logits.length !== plan.keys.length) throw new Error("Bc decision: LOGIT_ROWS");
  const { probabilities, logProbabilities } = distribution(options.logits);
  const teacherProbability = probabilities[rank]!;
  if (!(teacherProbability > 0)) throw new Error("Bc decision: LABEL_UNREACHABLE");
  let cumulativeBefore = 0;
  for (let index = 0; index < rank; index += 1) cumulativeBefore += probabilities[index]!;
  const uniform = cumulativeBefore + teacherProbability / 2;
  // A deep-trained tail can round the engineered midpoint onto the sample
  // rule's [0,1) boundary — that specific case is an honest label refusal.
  if (!(uniform >= 0 && uniform < 1)) throw new Error("Bc decision: UNIFORM_ENGINEERING");
  const selected = selectedIndex(options.logits, plan.keys, "sample", uniform);
  if (selected !== rank) throw new Error("Bc decision: UNIFORM_ENGINEERING");
  const candidates = enumerateCandidates(window.observationJson).candidates;
  const candidate = candidates[rank]!;
  let minerals = 0;
  let gas = 0;
  for (const action of candidate.actions) {
    if (action.kind === "deploy") minerals += UNIT_COST[action.unit];
    if (action.kind !== "classical") gas += specialGasCost(action.kind);
  }
  const permitId = plan.request.requestId;
  const sampling = { status: "unused" as const, root: 0, state: 0, drawCount: 0 };
  const journal = decisionJournalShape.parse({
    version: "chess-coach.decision.v2",
    attemptId: `bc-ep-${options.episodeIndex}`,
    permitId,
    planningOrdinal: options.ordinal,
    side: window.side,
    modelId: options.modelId,
    historyDigest: sha256(window.observationJson),
    featureVersion: FEATURE_VERSION,
    enumerationVersion: ENUMERATION_VERSION,
    orderedCandidateDigest: sha256(JSON.stringify(plan.keys)),
    injectedCount: 0,
    mode: "sample",
    selectedIndex: rank,
    selectedKey: plan.keys[rank],
    actions: candidate.actions,
    requestedSpend: { minerals, gas },
    uniform,
    selectedLogProbability: logProbabilities[rank]!,
    samplingBefore: sampling,
    samplingAfter: sampling,
  });
  return { journal, digest: sha256(JSON.stringify(journal)), features: plan.features, request: plan.request };
}

export type BcBars = {
  agreementThreshold: number;
  strengthMarginElo: number;
  minFinishedUnits: number;
  minWindows: number;
  bootstrap: number;
  level: number;
  maxCandidateAbortRate: number;
};

export type BcCampaignConfig = {
  trainSeeds: readonly number[];
  units: number;
  maxWindows: number;
  windowsPerEpisode: number;
  episodes: number;
  heldOutSeeds: readonly number[];
  bins: { channel: string; score: string; initialize: string };
  bars: BcBars;
  budgetMs: number;
  skipInjectedDiagnostic: boolean;
  out: string;
  clockNs?: () => bigint;
  /**
   * Operator post-reference (2026-12-03): recorded human-vs-strategic games
   * whose WINNER provides additional reference labels, appended after the
   * self-play corpus. Defaults resolve to every retained corpus file.
   */
  matchHistoryPaths?: readonly string[] | null;
};

export type BcPredeclaration = {
  version: "chess-coach.bc-predeclaration.v1";
  labelSource: typeof BC_LABEL_SOURCE;
  /** Post-reference label sources beyond the self-play teacher. */
  postReferences: readonly string[];
  /** The learning contract this campaign trains under — disclosed before training. */
  learningContract: {
    optimizer: "sgd";
    learningRate: number;
    objective: "summed cross-entropy + L2 (one step per episode)";
  };
  trainSeeds: readonly number[];
  heldOutSeeds: readonly number[];
  bars: BcBars;
  forkResolutions: {
    coveredLabelsOnly: true;
    acknowledgeCap: "selected <= 511 (frozen learning channel)";
    engineeredUniform: true;
    strengthEvaluated: "enumerated-only (no injected hint at play time)";
    injectedDiagnostic: "receipted diagnosis, never a bar";
  };
  p1: { gate: "agreement"; candidate: typeof BC_INJECTED_SCRIPT_ID; threshold: number; minWindows: number };
  p2: { gate: "non-inferior strength"; baseline: typeof STRATEGIC_SCRIPT_ID; candidate: typeof BC_SCRIPT_ID; marginElo: number };
  p3: { reinforceTrigger: "P1 && P2 && trained elo point estimate > untrained elo point estimate" };
};

/** Pure: the predeclared bars and seed tables, written before any training. */
export function bcPredeclaration(config: BcCampaignConfig): BcPredeclaration {
  return {
    version: "chess-coach.bc-predeclaration.v1",
    labelSource: BC_LABEL_SOURCE,
    postReferences: config.matchHistoryPaths && config.matchHistoryPaths.length > 0
      ? config.matchHistoryPaths.map((path) => `match-history-winner-plan: ${path.split("/").pop()}`)
      : [],
    learningContract: {
      optimizer: "sgd",
      learningRate: BC_LEARNING_RATE,
      objective: "summed cross-entropy + L2 (one step per episode)",
    },
    trainSeeds: [...config.trainSeeds],
    heldOutSeeds: [...config.heldOutSeeds],
    bars: config.bars,
    forkResolutions: {
      coveredLabelsOnly: true,
      acknowledgeCap: "selected <= 511 (frozen learning channel)",
      engineeredUniform: true,
      strengthEvaluated: "enumerated-only (no injected hint at play time)",
      injectedDiagnostic: "receipted diagnosis, never a bar",
    },
    p1: { gate: "agreement", candidate: BC_INJECTED_SCRIPT_ID, threshold: config.bars.agreementThreshold, minWindows: config.bars.minWindows },
    p2: { gate: "non-inferior strength", baseline: STRATEGIC_SCRIPT_ID, candidate: BC_SCRIPT_ID, marginElo: config.bars.strengthMarginElo },
    p3: { reinforceTrigger: "P1 && P2 && trained elo point estimate > untrained elo point estimate" },
  };
}

const initialConfig = (modelId: string) => ({
  version: "chess-coach.model-config.v1",
  architecture: "mlp-relu-32",
  featureVersion: FEATURE_VERSION,
  inputFeatures: FEATURES,
  hiddenUnits: 32,
  recordSha256: modelId,
});

const eloDiffOf = (rating: LadderRating, candidate: LadderScriptId, baseline: LadderScriptId): number | null => {
  const first = rating.entries.find((entry) => entry.script === candidate);
  const second = rating.entries.find((entry) => entry.script === baseline);
  return first && second ? first.elo - second.elo : null;
};

const strengthPhase = async (options: {
  config: BcCampaignConfig;
  phaseDir: string;
  candidate: LadderScriptId;
  injected: boolean;
  /** Diagnostic phases are receipts, never bars — the verdict file must say so. */
  diagnostic?: boolean;
  modelId: string;
  configPath: string;
  recordPath: string;
  clockNs: () => bigint;
}): Promise<{ verdict: LadderGateVerdict; rating: LadderRating; records: readonly LadderGameRecord[] }> => {
  const { config } = options;
  mkdirSync(options.phaseDir, { recursive: true });
  const scorer = new CheckpointScorer({
    executable: config.bins.score,
    configPath: options.configPath,
    recordPath: options.recordPath,
    modelId: options.modelId,
    clockNs: options.clockNs,
    workDeadlineNs: options.clockNs() + 3_600_000_000_000n,
    windowBudgetMs: config.budgetMs,
  });
  const scripts: Record<LadderScriptId, LadderSideDriver> = {
    [STRATEGIC_SCRIPT_ID]: strategicDriver,
    [options.candidate]: mlScript(options.candidate, { port: scorer, modelId: options.modelId }),
  };
  const plan = schedule([STRATEGIC_SCRIPT_ID, options.candidate], {
    // One paired unit per held-out seed — `games` is the total unit count.
    games: config.heldOutSeeds.length,
    seeds: config.heldOutSeeds.map((seedIndex) => ({ seedIndex, split: "heldOut" as const })),
  });
  const records = await runSchedule(plan, {
    scripts,
    maxWindows: 64,
    mlBudgetMs: config.budgetMs,
    injectTeacherOn: options.injected ? [options.candidate] : [],
    provenance: { modelId: options.modelId, scorerKind: "native", policyMode: "argmax" },
  });
  const rating = rate(records, { bootstrap: config.bars.bootstrap });
  const verdict = gate(records, {
    baseline: STRATEGIC_SCRIPT_ID,
    candidate: options.candidate,
    kind: "non-inferior",
    marginElo: config.bars.strengthMarginElo,
    bootstrap: config.bars.bootstrap,
    minFinishedUnits: config.bars.minFinishedUnits,
    maxCandidateAbortRate: config.bars.maxCandidateAbortRate,
    level: config.bars.level,
  });
  writeFileSync(join(options.phaseDir, "records.jsonl"), records.map((record) => JSON.stringify(record)).join("\n") + "\n", "utf8");
  writeJson(join(options.phaseDir, "rating.json"), rating);
  writeJson(join(options.phaseDir, "verdict.json"), options.diagnostic === true ? { ...verdict, diagnostic: true } : verdict);
  return { verdict, rating, records };
};

const agreementPhase = async (options: {
  config: BcCampaignConfig;
  phaseDir: string;
  modelId: string;
  configPath: string;
  recordPath: string;
  clockNs: () => bigint;
}): Promise<{ verdict: LadderAgreementVerdict; records: readonly LadderGameRecord[] }> => {
  const { config } = options;
  mkdirSync(options.phaseDir, { recursive: true });
  const scorer = new CheckpointScorer({
    executable: config.bins.score,
    configPath: options.configPath,
    recordPath: options.recordPath,
    modelId: options.modelId,
    clockNs: options.clockNs,
    workDeadlineNs: options.clockNs() + 3_600_000_000_000n,
    windowBudgetMs: config.budgetMs,
  });
  const scripts: Record<LadderScriptId, LadderSideDriver> = {
    [NAIVE_SCRIPT_ID]: naiveDriver,
    [BC_INJECTED_SCRIPT_ID]: mlScript(BC_INJECTED_SCRIPT_ID, { port: scorer, modelId: options.modelId }),
  };
  const plan = schedule([BC_INJECTED_SCRIPT_ID, NAIVE_SCRIPT_ID], {
    // One paired unit per held-out seed — `games` is the total unit count.
    games: config.heldOutSeeds.length,
    seeds: config.heldOutSeeds.map((seedIndex) => ({ seedIndex, split: "heldOut" as const })),
  });
  const records = await runSchedule(plan, {
    scripts,
    maxWindows: 64,
    mlBudgetMs: config.budgetMs,
    probeTeacherOn: [BC_INJECTED_SCRIPT_ID],
    injectTeacherOn: [BC_INJECTED_SCRIPT_ID],
    provenance: { modelId: options.modelId, scorerKind: "native", policyMode: "argmax" },
  });
  const verdict = agreementGate(records, {
    candidate: BC_INJECTED_SCRIPT_ID,
    threshold: config.bars.agreementThreshold,
    split: "heldOut",
    minWindows: config.bars.minWindows,
    bootstrap: config.bars.bootstrap,
    level: config.bars.level,
  });
  writeFileSync(join(options.phaseDir, "records.jsonl"), records.map((record) => JSON.stringify(record)).join("\n") + "\n", "utf8");
  writeJson(join(options.phaseDir, "verdict.json"), verdict);
  return { verdict, records };
};

export type BcCampaignReceipt = {
  version: typeof BC_CAMPAIGN_VERSION;
  labelSource: typeof BC_LABEL_SOURCE;
  p1: { verdict: string; reason: string; threshold: number; ci: [number, number]; statistic: number };
  p2: { verdict: string; reason: string; marginElo: number; ci: [number, number]; statistic: number };
  p3: { trigger: "on" | "off"; reason: string };
  untrainedEloDiff: number | null;
  trainedEloDiff: number | null;
  injectedDiagnostic: { eloDiff: number | null; run: boolean } | null;
  corpus: { windows: number; coveredWindows: number; notCoveredWindows: number };
  /** Post-reference priority can drop self-play games under a tight cap — disclosed here. */
  droppedSelfPlayGames: number;
  episodes: number;
  checkpoint: { recordSha256: string; parameterSha256: string | null };
  exitCode: 0 | 1 | 2;
  wallMs: number;
};

export type BcEpisodeReceipt = {
  version: "chess-coach.bc-episode.v1";
  episodeIndex: number;
  seedIndex: number;
  unit: number;
  windows: number;
  overflow: number;
  /** Windows whose label the frozen policy could not represent (skipped, receipted). */
  skippedLabelWindows: number;
  argmaxAgreement: number;
  objective: number;
  sampledDecisions: number;
  nonzeroPolicyGradient: boolean;
  parameterSha256: string;
  inputRecordSha256: string;
  recordSha256: string;
  wallMs: number;
};

/**
 * The BC pilot: predeclare → untrained floor → harvest → train → held-out
 * agreement (P1) and enumerated-only strength (P2) gates → injected strength
 * diagnostic. Every phase writes its receipt before the next starts.
 */
export async function bcCampaign(config: BcCampaignConfig): Promise<BcCampaignReceipt> {
  const clockNs = config.clockNs ?? process.hrtime.bigint;
  const out = resolve(config.out);
  const startedMs = Date.now();
  const phaseMs: Record<string, number> = {};
  // Guarded invariants: held-out seeds live strictly below the train floor
  // (disjointness is enforced, not assumed) and the out directory must be
  // empty or absent — receipts from different runs must never interleave.
  if (!Array.isArray(config.heldOutSeeds) || config.heldOutSeeds.length === 0) throw new Error("Bc campaign: HELD_OUT_SEEDS");
  for (const seedIndex of config.heldOutSeeds) {
    if (!Number.isSafeInteger(seedIndex) || seedIndex < 0 || seedIndex >= BC_TRAIN_SEED_FLOOR) {
      throw new Error(`Bc campaign: HELD_OUT_SEED ${seedIndex} must be within 0..${BC_TRAIN_SEED_FLOOR - 1}`);
    }
  }
  if (new Set(config.heldOutSeeds).size !== config.heldOutSeeds.length) throw new Error("Bc campaign: HELD_OUT_SEED_DUPLICATE");
  if (existsSync(out) && readdirSync(out).length > 0) {
    throw new Error(`Bc campaign: OUT_DIR_NOT_EMPTY ${out} — receipt generations must not interleave`);
  }
  const phase = async <T>(label: string, run: () => Promise<T> | T): Promise<T> => {
    const started = Date.now();
    try {
      return await run();
    } catch (error) {
      writeJson(join(out, "failure.json"), { error: String(error).slice(0, 512), phaseMs, phase: label });
      throw error;
    } finally {
      phaseMs[label] = Date.now() - started;
    }
  };

  mkdirSync(join(out, "checkpoint"), { recursive: true });
  mkdirSync(join(out, "episodes"), { recursive: true });
  mkdirSync(join(out, "scratch"), { recursive: true });

  // 1. Predeclaration — written before anything else exists.
  writeJson(join(out, "predeclaration.json"), bcPredeclaration(config));

  // 2. Initial checkpoint (the canonical seeded initial record).
  const initial = await phase("initialize", () => {
    const spawned = Bun.spawnSync([config.bins.initialize], { env: { RAYON_NUM_THREADS: "2" }, stdout: "pipe", stderr: "pipe", timeout: 10_000 });
    if (spawned.exitCode !== 0) throw new Error(`Bc campaign: INITIALIZE ${new TextDecoder().decode(spawned.stderr).slice(0, 192)}`);
    if (spawned.stdout.length > 8 * 1024 * 1024) throw new Error(`Bc campaign: INITIALIZE_OUTPUT_BOUND ${spawned.stdout.length}`);
    const bytes = Uint8Array.from(spawned.stdout);
    const modelId = sha256(bytes);
    writeFileSync(join(out, "checkpoint", "initial.bpk"), bytes, { mode: 0o600 });
    writeJson(join(out, "checkpoint", "initial.json"), initialConfig(modelId));
    return { bytes, modelId };
  });
  const initialRecordPath = join(out, "checkpoint", "initial.bpk");
  const initialConfigPath = join(out, "checkpoint", "initial.json");

  // 3. Untrained strength floor — the identical gate config the trained run faces.
  const untrained = await phase("untrained-gate", () => strengthPhase({
    config, phaseDir: join(out, "untrained-gate"), candidate: BC_SCRIPT_ID, injected: false,
    modelId: initial.modelId, configPath: initialConfigPath, recordPath: initialRecordPath, clockNs,
  }));

  // 4. Harvest the train corpus.
  const harvest = await phase("harvest", async () => {
    const selfPlay = await harvestBcWindows({
      seeds: config.trainSeeds, units: config.units, maxWindows: config.maxWindows,
    });
    return { report: selfPlay.report, windows: [...selfPlay.windows] };
  });
  writeJson(join(out, "corpus.json"), harvest.report);
  // Operator post-reference (2026-12-03): append the match-history winner
  // windows after the self-play corpus — a distinct label source, receipted
  // per corpus file.
  let matchHistoryWindows = 0;
  if (config.matchHistoryPaths && config.matchHistoryPaths.length > 0) {
    const matchHistory = await phase("match-history", () => {
      const files: { path: string; report?: MatchHistoryWinnerReport; error?: string; windows: number; coveredWindows: number }[] = [];
      for (const [fileIndex, path] of (config.matchHistoryPaths ?? []).entries()) {
        try {
          const history = JSON.parse(readFileSync(path, "utf8")) as { games: MatchHistoryGame[] };
          // 1000 seed slots per corpus file — game indexes never collide.
          const result = harvestMatchHistoryWinners(history.games, MATCH_HISTORY_SEED_BASE + 1000 * fileIndex);
          harvest.windows.push(...result.windows);
          matchHistoryWindows += result.windows.length;
          files.push({ path, report: result.report, windows: result.report.windows, coveredWindows: result.report.coveredWindows });
        } catch (error) {
          // Operator-supplied corpus files are fallible inputs: receipt the
          // failure and continue with the remaining files rather than kill a
          // multi-hour campaign. The predeclaration still lists the file.
          files.push({ path, error: String(error).slice(0, 256), windows: 0, coveredWindows: 0 });
        }
      }
      return files;
    });
    writeJson(join(out, "match-history.json"), matchHistory);
  }
  if (harvest.report.coveredWindows === 0) {
    throw new Error("Bc campaign: NO_COVERED_WINDOWS — the corpus yields no supervised labels");
  }
  const grouped = groupBcEpisodes(harvest.windows, config.windowsPerEpisode, config.episodes);
  if (config.matchHistoryPaths && config.matchHistoryPaths.length > 0 && matchHistoryWindows > 0 &&
    !grouped.slices.some((slice) => slice.seedIndex >= MATCH_HISTORY_SEED_BASE)) {
    throw new Error("Bc campaign: POST_REFERENCE_DROPPED — the episode cap excluded every winner game");
  }
  if (grouped.slices.every((slice) => slice.windows.length === 0)) {
    throw new Error("Bc campaign: NO_EPISODE_WINDOWS — every capped game is label-free");
  }

  // 5. Training loop — one native learner per episode over the evolving record.
  let currentBytes = initial.bytes;
  let currentModelId = initial.modelId;
  let currentConfig: ReturnType<typeof initialConfig> = initialConfig(initial.modelId);
  let parameterSha256: string | null = null;
  let episodesRun = 0;
  for (const slice of grouped.slices) {
    if (slice.windows.length === 0) continue;
    await phase(`episode-${slice.episodeIndex}`, async () => {
      const episodeStartNs = clockNs();
      const inputRecordSha256 = currentModelId;
      const recordPath = join(out, "scratch", `episode-${slice.episodeIndex}.bpk`);
      const episodeConfigPath = join(out, "scratch", `episode-${slice.episodeIndex}.json`);
      writeFileSync(recordPath, currentBytes, { mode: 0o600 });
      writeJson(episodeConfigPath, currentConfig);
      const scorer = new CheckpointScorer({
        executable: config.bins.score, configPath: episodeConfigPath, recordPath, modelId: currentModelId,
        clockNs, workDeadlineNs: episodeStartNs + 300_000_000_000n,
        windowBudgetMs: config.budgetMs,
      });
      const transport = new ProcessTransport({ runtime: "native", executable: config.bins.channel,
        arguments: [episodeConfigPath, recordPath, `bc-ep-${slice.episodeIndex}`], cwd: out },
      { frameBytes: 8 * 1024 * 1024, stdoutBytes: 16 * 1024 * 1024, stderrBytes: 65536 }, clockNs);
      const learner = new NativeLearner(`bc-ep-${slice.episodeIndex}`, currentModelId, transport, clockNs,
        episodeStartNs + 300_000_000_000n, episodeStartNs + 310_000_000_000n);
      let argmaxAgreement = 0;
      let skippedLabelWindows = 0;
      try {
        await learner.begin(0);
        for (const [ordinal, window] of slice.windows.entries()) {
          const plan = planBcDecision({ window, episodeIndex: slice.episodeIndex, ordinal, modelId: currentModelId });
          const raw = await scorer.score(encodeScoreRequestChecked(plan.request).json);
          const logits = (JSON.parse(raw.json) as { logits: readonly number[] }).logits;
          let decision: BcDecision;
          try {
            decision = buildBcDecision({ window, episodeIndex: slice.episodeIndex, ordinal, modelId: currentModelId, logits, plan });
          } catch (error) {
            // A label refusal (unreachable / engineering failure) skips one
            // window, receipted — never the episode. Scoring and channel
            // failures stay operational and propagate.
            if (error instanceof Error && error.message.startsWith("Bc decision:")) {
              skippedLabelWindows += 1;
              continue;
            }
            throw error;
          }
          await learner.accumulate({ journal: decision.journal, digest: decision.digest, features: decision.features });
          if (selectedIndex(logits, plan.keys, "argmax", null) === window.teacherRank) argmaxAgreement += 1;
        }
        if (skippedLabelWindows === slice.windows.length) {
          throw new Error(`Bc campaign: EPISODE_${slice.episodeIndex}_NO_LABELS — every window refused its label`);
        }
        const proposal = await learner.propose(1);
        if (proposal.kind !== "proposed") throw new Error(`Bc campaign: PROPOSAL ${proposal.kind}`);
        parameterSha256 = proposal.parameterSha256;
        currentBytes = Uint8Array.from(proposal.record);
        currentModelId = sha256(currentBytes);
        currentConfig = initialConfig(currentModelId);
        await learner.close();
        episodesRun += 1;
        const receipt: BcEpisodeReceipt = {
          version: "chess-coach.bc-episode.v1",
          episodeIndex: slice.episodeIndex,
          seedIndex: slice.seedIndex,
          unit: slice.unit,
          windows: slice.windows.length,
          overflow: slice.overflow,
          skippedLabelWindows,
          argmaxAgreement,
          objective: proposal.objective,
          sampledDecisions: proposal.sampledDecisions,
          nonzeroPolicyGradient: proposal.nonzeroPolicyGradient,
          parameterSha256: proposal.parameterSha256,
          inputRecordSha256,
          recordSha256: currentModelId,
          wallMs: Number(clockNs() - episodeStartNs) / 1e6,
        };
        writeJson(join(out, "episodes", `episode-${slice.episodeIndex}.json`), receipt);
      } catch (error) {
        await learner.close().catch(() => {});
        throw error;
      }
    });
  }

  // 6. Final checkpoint; scratch bytes are re-derivable by determinism.
  const modelPath = join(out, "checkpoint", "model.bpk");
  const modelConfigPath = join(out, "checkpoint", "model.json");
  writeFileSync(modelPath, currentBytes, { mode: 0o600 });
  writeJson(modelConfigPath, currentConfig);
  rmSync(join(out, "scratch"), { recursive: true, force: true });

  // 7. P1 — agreement gate on held-out, trained, injected.
  const agreement = await phase("agreement-gate", () => agreementPhase({
    config, phaseDir: join(out, "agreement"), modelId: currentModelId,
    configPath: modelConfigPath, recordPath: modelPath, clockNs,
  }));

  // 8. P2 — strength gate on held-out, trained, enumerated-only.
  const trained = await phase("strength-gate", () => strengthPhase({
    config, phaseDir: join(out, "strength"), candidate: BC_SCRIPT_ID, injected: false,
    modelId: currentModelId, configPath: modelConfigPath, recordPath: modelPath, clockNs,
  }));

  // 9. Injected strength diagnostic — a receipt, never a bar.
  let injectedDiagnostic: { eloDiff: number | null; run: boolean };
  if (config.skipInjectedDiagnostic) {
    injectedDiagnostic = { eloDiff: null, run: false };
  } else {
    const diagnostic = await phase("injected-diagnostic", () => strengthPhase({
      config, phaseDir: join(out, "strength-injected-diagnostic"), candidate: BC_INJECTED_SCRIPT_ID, injected: true, diagnostic: true,
      modelId: currentModelId, configPath: modelConfigPath, recordPath: modelPath, clockNs,
    }));
    injectedDiagnostic = { eloDiff: eloDiffOf(diagnostic.rating, BC_INJECTED_SCRIPT_ID, STRATEGIC_SCRIPT_ID), run: true };
  }

  // 10. Summary.
  const p1Pass = agreement.verdict.decision === "pass";
  const p2Pass = trained.verdict.decision === "pass";
  const untrainedEloDiff = eloDiffOf(untrained.rating, BC_SCRIPT_ID, STRATEGIC_SCRIPT_ID);
  const trainedEloDiff = eloDiffOf(trained.rating, BC_SCRIPT_ID, STRATEGIC_SCRIPT_ID);
  const p3On = p1Pass && p2Pass && trainedEloDiff !== null && untrainedEloDiff !== null && trainedEloDiff > untrainedEloDiff;
  const selfPlayGames = new Set(
    harvest.windows.filter((window) => window.seedIndex < MATCH_HISTORY_SEED_BASE).map((window) => `${window.seedIndex}:${window.unit}`),
  ).size;
  const trainedSelfPlayGames = new Set(grouped.slices.filter((slice) => slice.seedIndex < MATCH_HISTORY_SEED_BASE).map((slice) => `${slice.seedIndex}:${slice.unit}`)).size;
  const receipt: BcCampaignReceipt = {
    version: BC_CAMPAIGN_VERSION,
    labelSource: BC_LABEL_SOURCE,
    p1: { verdict: agreement.verdict.decision, reason: agreement.verdict.reason,
      threshold: config.bars.agreementThreshold, ci: agreement.verdict.ci, statistic: agreement.verdict.statistic },
    p2: { verdict: trained.verdict.decision, reason: trained.verdict.reason,
      marginElo: config.bars.strengthMarginElo, ci: trained.verdict.ci, statistic: trained.verdict.statistic },
    p3: {
      trigger: p3On ? "on" : "off",
      reason: !p1Pass ? `P1 ${agreement.verdict.decision} — BC data insufficient, REINFORCE withheld`
        : !p2Pass ? `P2 ${trained.verdict.decision} — imitation without strength carry-over, REINFORCE withheld`
        : trainedEloDiff === null || untrainedEloDiff === null ? "elo point estimates unavailable"
        : p3On ? "P1 and P2 passed and the trained elo point estimate exceeds the untrained floor"
        : "trained elo point estimate does not exceed the untrained floor",
    },
    untrainedEloDiff,
    trainedEloDiff,
    injectedDiagnostic,
    corpus: { windows: harvest.report.windows, coveredWindows: harvest.report.coveredWindows, notCoveredWindows: harvest.report.notCoveredWindows },
    droppedSelfPlayGames: Math.max(0, selfPlayGames - trainedSelfPlayGames),
    episodes: episodesRun,
    checkpoint: { recordSha256: currentModelId, parameterSha256 },
    // A decisive fail outranks inconclusive: pass requires both, fail if any
    // bar decisively failed, inconclusive only when nothing decisive failed.
    exitCode: p1Pass && p2Pass ? 0
      : agreement.verdict.decision === "fail" || trained.verdict.decision === "fail" ? 1
      : 2,
    wallMs: Date.now() - startedMs,
  };
  writeJson(join(out, "summary.json"), { ...receipt, phaseMs });
  return receipt;
}
