// SPEC: _spec/ml-stockfish-gate.puml
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { createReadStream, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createArenaFeed,
  STOCKFISH_UCI_RESPONSE_HEADROOM_MS,
  StockfishFeedError,
} from "../../../packages/starchess-arena/src/feed/nodeStockfishFeed";
import type { EngineFeed } from "../../../packages/starchess-arena/src/feed/types";
import { strategicScript } from "../../../packages/starchess-arena/src/players/strategic";
import { LadderTimeoutError, type LadderSideDriver } from "../../../packages/runtime/src/ladder/drivers";
import { gate } from "../../../packages/runtime/src/ladder/gate";
import { EXPERIMENT_OPENING_VERSION } from "../../../packages/runtime/src/ladder/openings";
import { runLadderGame, type LadderReplayStep } from "../../../packages/runtime/src/ladder/runner";
import { schedule, type PairedUnit } from "../../../packages/runtime/src/ladder/schedule";
import type { ScActionInput, StarChessColor } from "../../../packages/starchess-core/src/engine/index";
import { select } from "../search";
import { stockfishGateOpenings, STOCKFISH_GATE_OPENING_SETTINGS, type PanelOpening } from "./panel";
import { prepareDistilled } from "./search-distillation";
import { buildThreeWayReplay, encodeThreeWayReviewExport } from "./three-way-replay";

const ML = "adjutant-search-distilled";
const STOCKFISH = "adjutant-strategic-stockfish";
const INITIAL_BUDGET_MS = 150;
const CONFIRMATION_BUDGET_MS = 200;
const POST_FEED_MS = 8;
const MODEL_ID = "dec3187087734463557ebec0d274a7295d0c5d67e597f8aed2edb0affa64fe13";
const POLICY_ID = "4d6b6d1ed1058c83902ba981cc0539892e4545be0e82bd4ecfc41075fe948f90";
const VALUE_ID = "08c95d7ec9bf0b7f0fd6688360ec7d3d0355eff64d863342c1f9c1453deea1e6";
const GATE = {
  baseline: STOCKFISH,
  candidate: ML,
  kind: "superior",
  marginElo: 0,
  minFinishedUnits: STOCKFISH_GATE_OPENING_SETTINGS.pairedCount,
  maxCandidateAbortRate: 0,
  level: 0.95,
  bootstrap: 6000,
} as const;

const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export async function withPlanningDeadline<T>(
  side: StarChessColor,
  budgetMs: number,
  plan: (deadlineMs: number) => T | Promise<T>,
  options: { now?: () => number; onTimeout?: () => void } = {},
): Promise<T> {
  const now = options.now ?? (() => performance.now());
  const deadline = now() + budgetMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new LadderTimeoutError(side)), budgetMs);
    });
    const value = await Promise.race([Promise.resolve().then(() => plan(deadline)), expired]);
    if (now() > deadline) throw new LadderTimeoutError(side);
    return value;
  } catch (error) {
    if (error instanceof LadderTimeoutError) options.onTimeout?.();
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function newFeedStats() {
  return {
    windows: 0,
    batches: 0,
    projectedCandidates: 0,
    refusals: {} as Record<string, number>,
    scoredCandidates: 0,
    scoredPositions: 0,
    distinctScoringWindows: 0,
    windowsWithoutScores: 0,
    budgetSkippedCandidates: 0,
    noScoreCandidates: 0,
    engineTimeouts: 0,
    adapterFailures: 0,
  };
}

type FeedStats = ReturnType<typeof newFeedStats>;
type OpenFeed = Awaited<ReturnType<typeof createArenaFeed>>;
type FrozenMl = Awaited<ReturnType<typeof prepareDistilled>>;

function stockfishDriver(engine: OpenFeed, stats: FeedStats, timings: number[], budgetMs: number): LadderSideDriver {
  return {
    kind: "snapshot",
    scriptId: STOCKFISH,
    recipientObservation: true,
    async plan(snapshot, context) {
      const start = performance.now();
      stats.windows++;
      const scored = new Set<string>();
      try {
        return await withPlanningDeadline(context.side, budgetMs, async (deadlineMs) => {
          const state: { failure?: { cause: unknown } } = {};
          const feed: EngineFeed = {
            name: engine.feed.name,
            async evaluate(candidates, options) {
              stats.batches++;
              const suggestions = await engine.feed.evaluate(candidates, {
                ...options,
                deadlineMs: deadlineMs - POST_FEED_MS,
              });
              assert.equal(suggestions.length, candidates.length);
              for (const [index, suggestion] of suggestions.entries()) {
                const candidate = candidates[index]!;
                assert.equal(suggestion.from, candidate.from);
                if (suggestion.timedOut) stats.budgetSkippedCandidates++;
                else if (suggestion.cp === null && suggestion.mateIn === null) stats.noScoreCandidates++;
                else {
                  stats.scoredCandidates++;
                  scored.add(candidate.fen);
                }
              }
              return suggestions;
            },
          };
          const player = strategicScript({
            feed,
            onProjection(projection) {
              if (projection.ok) stats.projectedCandidates++;
              else stats.refusals[projection.reason] = (stats.refusals[projection.reason] ?? 0) + 1;
            },
            onFeedFailure(cause) {
              state.failure = { cause };
              if (cause instanceof StockfishFeedError && cause.code === "timeout") stats.engineTimeouts++;
              else stats.adapterFailures++;
            },
          });
          const result = await player.play(snapshot, {
            color: context.side,
            bank: context.bank,
            storedFor: context.storedFor,
            kvs: context.kvs,
            ccIntel: context.ccIntel,
            runnerMemory: context.runnerMemory,
            attackerMemory: context.attackerMemory,
            rng: context.rng,
            movetimeMs: budgetMs,
          });
          if (state.failure) {
            if (state.failure.cause instanceof StockfishFeedError && state.failure.cause.code === "timeout") {
              throw new LadderTimeoutError(context.side);
            }
            throw state.failure.cause;
          }
          const actions = (result.snapshot.queue?.actions ?? [])
            .map(({ seq: _seq, ...action }) => action) as ScActionInput[];
          return { actions };
        }, { onTimeout: engine.stop });
      } finally {
        timings.push(performance.now() - start);
        stats.scoredPositions += scored.size;
        if (scored.size > 1) stats.distinctScoringWindows++;
        if (scored.size === 0) stats.windowsWithoutScores++;
      }
    },
  };
}

function mlDriver(learned: FrozenMl, timings: number[], budgetMs: number): LadderSideDriver {
  return {
    kind: "snapshot",
    scriptId: ML,
    recipientObservation: true,
    async plan(snapshot, context) {
      const start = performance.now();
      try {
        return await withPlanningDeadline(context.side, budgetMs, () => ({
          actions: select(snapshot, context, learned).selected,
        }));
      } finally {
        timings.push(performance.now() - start);
      }
    },
  };
}

function latency(timings: readonly number[]) {
  const sorted = [...timings].sort((a, b) => a - b);
  return {
    calls: sorted.length,
    meanMs: sorted.length ? sorted.reduce((sum, ms) => sum + ms, 0) / sorted.length : null,
    p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1] ?? null,
    maxMs: sorted.at(-1) ?? null,
  };
}

function matchup(openings: readonly PanelOpening[], split: "train" | "heldOut") {
  assert.equal(new Set(openings.map(({ identity }) => identity)).size, openings.length, "Repeated opening positions");
  return schedule([STOCKFISH, ML], {
    games: openings.length,
    seeds: openings.map(({ seedIndex }) => ({ seedIndex, split })),
  });
}

async function playGame(
  unit: PairedUnit,
  half: 0 | 1,
  opening: PanelOpening,
  enginePath: string,
  engineId: string,
  learned: FrozenMl,
  budgetMs: number,
  replayPrefix?: string,
) {
  const engine = await createArenaFeed(budgetMs, { stockfishPath: enginePath, requireReal: true });
  const stats = newFeedStats();
  const timings = { ml: [] as number[], stockfish: [] as number[] };
  const steps: LadderReplayStep[] = [];
  const startedAt = new Date().toISOString();
  try {
    assert.equal(engine.engineId, engineId);
    assert.equal(engine.feed.name, "node-stockfish");
    const record = await runLadderGame(unit, half, {
      scripts: {
        [ML]: mlDriver(learned, timings.ml, budgetMs),
        [STOCKFISH]: stockfishDriver(engine, stats, timings.stockfish, budgetMs),
      },
      provenance: { modelId: learned.modelId },
      openingSource: {
        version: EXPERIMENT_OPENING_VERSION,
        load(seedIndex) {
          assert.equal(seedIndex, opening.seedIndex);
          return structuredClone(opening.opening);
        },
      },
      onReplayStep: replayPrefix ? (step) => { steps.push(step); } : undefined,
    });
    const replay = replayPrefix && record.status === "finished" ? buildThreeWayReplay(record, steps, {
      id: `${replayPrefix}-s${record.seedIndex}-${record.colourOfA}`,
      startedAt,
      endedAt: new Date().toISOString(),
      perspectiveScriptId: ML,
    }) : null;
    return { record, stats, timings, replay };
  } finally {
    engine.stop();
  }
}

type Played = Awaited<ReturnType<typeof playGame>>;

export function countExposedPairs(games: readonly { record: { unitId: string }; stats: Pick<FeedStats, "distinctScoringWindows"> }[]) {
  return new Set(games.filter(({ stats }) => stats.distinctScoringWindows > 0).map(({ record }) => record.unitId)).size;
}

function summarize(games: readonly Played[]) {
  const counts = { wins: 0, draws: 0, losses: 0, aborts: 0, fallbacks: 0 };
  const feed = newFeedStats();
  for (const { record, stats } of games) {
    if (record.status === "aborted") counts.aborts++;
    else if (record.usedFallback) counts.fallbacks++;
    else if (record.outcome?.draw) counts.draws++;
    else if ((record.outcome?.winner === record.colourOfA ? record.a : record.b) === ML) counts.wins++;
    else counts.losses++;
    for (const [reason, count] of Object.entries(stats.refusals)) {
      feed.refusals[reason] = (feed.refusals[reason] ?? 0) + count;
    }
    for (const key of Object.keys(feed) as (keyof FeedStats)[]) {
      if (key !== "refusals") feed[key] += stats[key];
    }
  }
  return {
    counts,
    feed,
    exposedPairs: countExposedPairs(games),
    latency: {
      ml: latency(games.flatMap(({ timings }) => timings.ml)),
      stockfish: latency(games.flatMap(({ timings }) => timings.stockfish)),
    },
  };
}

async function binaryDigest(path: string) {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest("hex");
}

async function sourceDigests() {
  const files = [
    "stockfish-gate.ts", "panel.ts", "three-way-replay.ts", "search-distillation.ts", "learned-value.ts",
    "../ranker.ts", "../search.ts", "../../../packages/runtime/src/ladder/runner.ts",
    "../../../packages/starchess-arena/src/feed/nodeStockfishFeed.ts",
    "../../../packages/starchess-arena/src/feed/types.ts",
    "../../../packages/starchess-arena/src/players/strategic.ts",
    "../../../packages/starchess-core/src/replay/fen.ts",
  ];
  return Promise.all(files.map(async (file) => ({ file, sha256: hash(await Bun.file(new URL(file, import.meta.url)).text()) })));
}

async function main() {
  const [flag, attemptArg, ...extra] = Bun.argv.slice(2);
  const confirmation = flag === "--confirmation";
  const usage = "Usage: STOCKFISH_PATH=/path/to/stockfish pnpm ladder:stockfish-gate [--confirmation [1|2|3]]";
  assert(flag === undefined || (confirmation && extra.length === 0), usage);
  const attempt = Number(attemptArg ?? "1");
  assert(attempt === 1 || attempt === 2 || attempt === 3, usage);
  const panelIndex = confirmation ? attempt : 0;
  const budgetMs = confirmation ? CONFIRMATION_BUDGET_MS : INITIAL_BUDGET_MS;
  const enginePath = Bun.which(process.env.STOCKFISH_PATH ?? "stockfish");
  assert(enginePath, "Set STOCKFISH_PATH to an executable Stockfish binary");
  const path = realpathSync(enginePath);
  const engineSha256 = await binaryDigest(path);
  const probe = await createArenaFeed(budgetMs, { stockfishPath: path, requireReal: true });
  const identity = probe.engineId;
  probe.stop();
  assert(typeof identity === "string" && identity.startsWith("Stockfish"), "A real Stockfish UCI identity is required");
  const engineId: string = identity;
  const { settings, warmup, heldOut, priorIdentityCount, skipped } = stockfishGateOpenings(panelIndex);
  const warmupSchedule = matchup(warmup, "train");
  const heldOutSchedule = matchup(heldOut, "heldOut");
  const learned = await prepareDistilled();
  assert.equal(learned.modelId, MODEL_ID);
  const modelEvidence = learned.evidence as { policyId: string; valueId: string };
  assert.equal(modelEvidence.policyId, POLICY_ID);
  assert.equal(modelEvidence.valueId, VALUE_ID);

  const revision = Bun.spawnSync({
    cmd: ["git", "rev-parse", "HEAD"],
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
  });
  assert(revision.success);
  const describe = ({ seedIndex, identity, opening }: PanelOpening) => ({
    seedIndex, identity, prologueWindows: opening.prologueWindows, tail: opening.session.history.at(-1),
  });
  const declaration = {
    version: "chess-coach.ml-stockfish-gate.v1",
    engineBaseCommit: revision.stdout.toString().trim(),
    sources: await sourceDigests(),
    engine: { id: engineId, sha256: engineSha256, threads: 1, hashMiB: 16, freshProcessPerGame: true },
    learned: { modelId: MODEL_ID, policyId: POLICY_ID, valueId: VALUE_ID },
    budget: {
      planningMs: budgetMs,
      reserveAfterFeedMs: POST_FEED_MS,
      uciResponseHeadroomMs: STOCKFISH_UCI_RESPONSE_HEADROOM_MS,
      enforcement: "driver wall-clock",
    },
    gate: GATE,
    exposure: { minimumDistinctScoredPositionsInOneWindow: 2, minimumExposedPairs: GATE.minFinishedUnits },
    panel: {
      settings,
      priorIdentityCount,
      skipped,
      warmup: warmup.map(describe),
      heldOut: heldOut.map(describe),
    },
    schedule: { warmup: warmupSchedule, heldOut: heldOutSchedule },
  };
  const outRoot = fileURLToPath(new URL("./receipts", import.meta.url));
  mkdirSync(outRoot, { recursive: true });
  const out = mkdtempSync(join(outRoot, "stockfish-gate-"));
  const predeclaration = json(declaration);
  await Bun.write(join(out, "predeclaration.json"), predeclaration);
  console.log(`Phase 4 predeclared ${hash(predeclaration)} in ${out}`);

  const openingBySeed = new Map([...warmup, ...heldOut].map((entry) => [entry.seedIndex, entry]));
  const play = async (units: readonly PairedUnit[], replayPrefix?: string) => {
    const games: Played[] = [];
    for (const [index, unit] of units.entries()) {
      const opening = openingBySeed.get(unit.seed.seedIndex);
      assert(opening);
      for (const half of [0, 1] as const) {
        games.push(await playGame(unit, half, opening, path, engineId, learned, budgetMs, replayPrefix));
      }
      if (replayPrefix && (index + 1) % 4 === 0) console.log(`Rated opening pairs ${index + 1}/${units.length}`);
    }
    return games;
  };
  const warmupGames = await play(warmupSchedule.units);
  const warm = summarize(warmupGames);
  await Bun.write(join(out, "warmup.json"), json({ ...warm, games: warmupGames.map(({ record, stats }) => ({ record, stats })) }));
  assert(warm.counts.aborts === 0 && warm.exposedPairs === warmup.length, "Warm-up failed time or real-feed checks");
  console.log(`Warm-up verified Stockfish scores on ${warm.exposedPairs} excluded opening pairs`);

  const rated = await play(heldOutSchedule.units, basename(out));
  const records = rated.map(({ record }) => record);
  assert.equal(records.length, heldOut.length * 2);
  const strengthGate = gate(records, GATE);
  const evidence = summarize(rated);
  const qualified = evidence.exposedPairs === GATE.minFinishedUnits
    && evidence.counts.aborts === 0 && evidence.counts.fallbacks === 0
    && evidence.feed.adapterFailures === 0 && evidence.feed.engineTimeouts === 0;
  const replayGames = rated.flatMap(({ replay }) => replay ? [replay] : []);
  assert.equal(replayGames.length + evidence.counts.aborts, records.length);
  const recordsText = records.map((record) => JSON.stringify(record)).join("\n") + "\n";
  const replayText = encodeThreeWayReviewExport(replayGames);
  await Bun.write(join(out, "records.jsonl"), recordsText);
  await Bun.write(join(out, "games.review.json"), replayText);
  await Bun.write(join(out, "feed-by-game.json"), json(rated.map(({ record, replay, stats, timings }) => ({
    recordId: record.recordId,
    reviewId: replay?.id ?? null,
    historyTailDigest: record.integrity.historyTailDigest,
    stats,
    latency: { ml: latency(timings.ml), stockfish: latency(timings.stockfish) },
  }))));
  const summary = {
    predeclarationSha256: hash(predeclaration),
    ...evidence,
    strengthGate,
    decision: qualified ? strengthGate.decision : "inconclusive",
    qualified,
    records: { file: "records.jsonl", sha256: hash(recordsText), count: records.length },
    replays: { file: "games.review.json", sha256: hash(replayText), count: replayGames.length },
  };
  await Bun.write(join(out, "summary.json"), json(summary));
  console.log(json(summary));
  process.exitCode = qualified ? strengthGate.exitCode : 2;
}

if (import.meta.main) await main();
