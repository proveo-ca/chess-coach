// SPEC: _spec/learning-runtime.puml, _spec/ladder-gate.puml
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { repositoryScratch } from "./repository-scratch";
import { FEATURES } from "@chess-coach/policy";
import { enumerateCandidates } from "@chess-coach/policy";
import { CheckpointScorer } from "../src/ladder/checkpoint-port";
import {
  BC_LABEL_SOURCE,
  BC_SCRIPT_ID,
  BC_TRAIN_SEED_FLOOR,
  bcCampaign,
  bcPredeclaration,
  buildBcDecision,
  groupBcEpisodes,
  harvestBcWindows,
  planBcDecision,
} from "../src/ladder/bc-campaign";
import type { BcCampaignConfig, BcWindow } from "../src/ladder/bc-campaign";
import { injectedCandidateRow } from "../src/ladder/candidate-row";
import { planKey } from "../src/ladder/plan-key";
import { mlScript, portFromScorerFn } from "../src/ladder/ml-script";
import { openGame } from "../../contracts/src/game-session";
import { initializeGame } from "../../contracts/src/game-session";
import { selectedIndex } from "../src/policy-session";
import { decisionJournalShape } from "../../contracts/src/episode";

const campaignConfig = (overrides: Partial<BcCampaignConfig> = {}): BcCampaignConfig => ({
  trainSeeds: [100],
  units: 1,
  maxWindows: 2,
  windowsPerEpisode: 4,
  episodes: 2,
  heldOutSeeds: [0],
  bins: { channel: "/bin/true", score: "/bin/true", initialize: "/bin/true" },
  bars: {
    agreementThreshold: 0.3,
    strengthMarginElo: 100,
    minFinishedUnits: 1,
    minWindows: 1,
    bootstrap: 20,
    level: 0.95,
    maxCandidateAbortRate: 0.1,
  },
  budgetMs: 30_000,
  skipInjectedDiagnostic: true,
  out: `${repositoryScratch("bc-")}/unused`,
  ...overrides,
});

test("bcPredeclaration writes the bars, seed tables and fork resolutions before anything exists", () => {
  const config = campaignConfig({ trainSeeds: [100, 101], heldOutSeeds: [0, 1] });
  const first = bcPredeclaration(config);
  const second = bcPredeclaration(config);
  expect(first).toEqual(second);
  expect(first.labelSource).toBe(BC_LABEL_SOURCE);
  expect(first.trainSeeds).toEqual([100, 101]);
  expect(first.heldOutSeeds).toEqual([0, 1]);
  expect(first.forkResolutions.coveredLabelsOnly).toBe(true);
  expect(first.forkResolutions.strengthEvaluated).toContain("enumerated-only");
  expect(first.p1.threshold).toBe(config.bars.agreementThreshold);
  expect(first.p2.marginElo).toBe(config.bars.strengthMarginElo);
});

test("harvestBcWindows is deterministic, guards the train-seed floor and reconciles its accounting", async () => {
  expect(() => harvestBcWindows({ seeds: [BC_TRAIN_SEED_FLOOR - 1], units: 1 })).toThrow();
  expect(() => harvestBcWindows({ seeds: [100, 100], units: 1 })).toThrow();
  const first = await harvestBcWindows({ seeds: [100, 101], units: 1, maxWindows: 2 });
  const second = await harvestBcWindows({ seeds: [100, 101], units: 1, maxWindows: 2 });
  expect(JSON.stringify(second.windows)).toBe(JSON.stringify(first.windows));
  const { report, windows } = first;
  expect(report.version).toBe("chess-coach.bc-corpus.v1");
  expect(report.labelSource).toBe(BC_LABEL_SOURCE);
  expect(report.games).toBe(2);
  expect(report.skippedGames).toBe(0);
  expect(report.coveredWindows + report.notCoveredWindows).toBe(report.windows);
  expect(windows.length).toBe(report.windows);
  expect(windows.every((window) => window.seedIndex >= BC_TRAIN_SEED_FLOOR)).toBe(true);
  // Every covered window re-enumerates to its recorded rank, and the teacher
  // plan forms a strict candidate row.
  for (const window of windows) {
    if (window.teacherRank === null) continue;
    const keys = enumerateCandidates(window.observationJson).candidates.map((candidate) => planKey(candidate.actions));
    expect(keys.indexOf(window.teacherKey)).toBe(window.teacherRank);
    expect(injectedCandidateRow(window.teacherActions, window.side)).not.toBeNull();
  }
}, 60_000);

test("bcCampaign refuses held-out seeds at or above the train floor, duplicates and non-empty out dirs", async () => {  const config = campaignConfig;
  await expect(bcCampaign({ ...config(), heldOutSeeds: [BC_TRAIN_SEED_FLOOR] })).rejects.toThrow("HELD_OUT_SEED");
  await expect(bcCampaign({ ...config(), heldOutSeeds: [0, 0] })).rejects.toThrow("HELD_OUT_SEED_DUPLICATE");
  // A non-empty receipt directory from another generation must never interleave.
  const out = repositoryScratch("bc-existing-");
  writeFileSync(`${out}/existing`, "prior run");
  await expect(bcCampaign({ ...config(), out })).rejects.toThrow("OUT_DIR_NOT_EMPTY");
}, 30_000);

test("groupBcEpisodes slices covered windows per game in deterministic order with overflow counted", () => {
  const window = (seedIndex: number, unit: number, windowOrdinal: number, rank: number | null): BcWindow => ({
    seedIndex, unit, window: windowOrdinal, side: "w",
    observationJson: "{}", teacherActions: [], teacherKey: "[]", teacherRank: rank,
  });
  const windows = [
    window(102, 0, 0, 3), window(102, 0, 1, null), window(102, 0, 2, 4), window(102, 0, 3, 5),
    window(100, 0, 0, 0), window(100, 0, 1, 1),
    window(101, 0, 0, null), window(101, 0, 1, null),
  ];
  const { slices, skippedEmptyGames } = groupBcEpisodes(windows, 2, 64);
  // Game 101 has no covered windows; games order by seed.
  expect(skippedEmptyGames).toBe(1);
  expect(slices.map((slice) => slice.seedIndex)).toEqual([100, 102]);
  expect(slices[0]!.windows).toHaveLength(2);
  expect(slices[0]!.overflow).toBe(0);
  expect(slices[1]!.windows).toHaveLength(2);
  expect(slices[1]!.overflow).toBe(1);
  expect(groupBcEpisodes(windows, 2, 1).slices).toHaveLength(1);
  expect(() => groupBcEpisodes(windows, 2, 513)).toThrow("EPISODE_CAP");
});

test("post-reference games survive a tight episode cap (operator directive)", () => {
  const reference = (seedIndex: number): Record<string, unknown> => ({
    seedIndex, unit: 0, window: 0, side: "w", observationJson: "{}",
    teacherActions: [], teacherKey: "[]", teacherRank: 0,
  });
  const windows = [reference(100), reference(101), reference(9000), reference(9010)];
  const { slices } = groupBcEpisodes(windows as never, 64, 1);
  // A plain ascending sort would pick seed 100 and silently discard every
  // winner game — the strict cap must include the post-reference instead.
  expect(slices).toHaveLength(1);
  expect(slices[0]!.seedIndex).toBeGreaterThanOrEqual(9000);
});

test("buildBcDecision journals a true sampled event for the teacher row, at edge and tiny-probability ranks", async () => {
  const { windows } = await harvestBcWindows({ seeds: [100], units: 1, maxWindows: 2 });
  const covered = windows.filter((window) => window.teacherRank !== null);
  expect(covered.length).toBeGreaterThan(0);
  const window = covered[0]!;
  const rank = window.teacherRank;
  if (rank === null) throw new Error("fixture: expected a covered window");
  const rows = enumerateCandidates(window.observationJson).candidates.length;

  for (const makeLogits of [
    () => Array.from({ length: rows }, () => 0),
    () => Array.from({ length: rows }, () => -600),
  ]) {
    const plan = planBcDecision({ window, episodeIndex: 7, ordinal: 3, modelId: "a".repeat(64) });
    const decision = buildBcDecision({ window, episodeIndex: 7, ordinal: 3, modelId: "a".repeat(64), logits: makeLogits(), plan });
    const journal = decisionJournalShape.parse(JSON.parse(JSON.stringify(decision.journal)));
    expect(journal.mode).toBe("sample");
    expect(journal.injectedCount).toBe(0);
    expect(journal.selectedIndex).toBe(rank);
    expect(journal.selectedKey).toBe(window.teacherKey);
    expect(journal.samplingBefore).toEqual({ status: "unused", root: 0, state: 0, drawCount: 0 });
    expect(journal.samplingAfter).toEqual(journal.samplingBefore);
    expect(journal.permitId).toBe(decision.request.requestId);
    // The engineered uniform really does select the teacher row under the sample rule.
    expect(selectedIndex(makeLogits(), plan.keys, "sample", journal.uniform)).toBe(rank);
    const rerun = buildBcDecision({ window, episodeIndex: 7, ordinal: 3, modelId: "a".repeat(64), logits: makeLogits(), plan: planBcDecision({ window, episodeIndex: 7, ordinal: 3, modelId: "a".repeat(64) }) });
    expect(rerun.digest).toBe(decision.digest);
  }

  // A teacher row underflowed to zero probability is an honest refusal, not a fake sample.
  const plan = planBcDecision({ window, episodeIndex: 7, ordinal: 3, modelId: "a".repeat(64) });
  const starved = Array.from({ length: rows }, () => 0);
  starved[rank] = -1_000;
  expect(() => buildBcDecision({ window, episodeIndex: 7, ordinal: 3, modelId: "a".repeat(64), logits: starved, plan })).toThrow("LABEL_UNREACHABLE");
}, 60_000);

test("an ml seat without injected actions plays fog-honest enumerated-only requests", async () => {
  const opened = openGame(initializeGame());
  const observation = structuredClone(opened.session.recipients.w.observation);
  Reflect.set(observation.own, "minerals", 0);
  Reflect.set(observation.own, "gas", 0);
  const observationJson = JSON.stringify(observation);
  const enumerated = enumerateCandidates(observationJson).candidates.length;
  expect(enumerated).toBeGreaterThan(1);
  const captured: number[] = [];
  const port = portFromScorerFn((request) => {
    captured.push(request.rows);
    return Array.from({ length: request.rows }, (_, index) => (index === 0 ? 1 : -1));
  });
  const driver = mlScript(BC_SCRIPT_ID, { port, modelId: "0".repeat(64) });
  const plan = await driver.plan({
    side: "w",
    observationJson,
    budgetMs: 10_000,
    clockNs: () => 0n,
    rng: () => 0.5,
  });
  expect(plan.injectedCount).toBe(0);
  expect(captured).toEqual([enumerated]);
  expect(captured[0]!).toBeLessThanOrEqual(512);
  expect(captured[0]! * FEATURES).toBe(enumerated * FEATURES);
  expect(plan.actions).toBeDefined();
});

test("CheckpointScorer rejects relative paths and malformed model ids", () => {
  const base = { configPath: "/abs/config.json", recordPath: "/abs/model.bpk", modelId: "a".repeat(64), clockNs: () => 0n, workDeadlineNs: 1n };
  expect(() => new CheckpointScorer({ executable: "policy-score", ...base })).toThrow();
  expect(() => new CheckpointScorer({ executable: "/abs/policy-score", ...base, modelId: "nothex" })).toThrow();
  expect(() => new CheckpointScorer({ executable: "/abs/policy-score", ...base, recordPath: "rel/model.bpk" })).toThrow();
  expect(new CheckpointScorer({ executable: "/abs/policy-score", ...base })).toBeDefined();
});
