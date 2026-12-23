// SPEC: _spec/ml-live-evaluation.puml
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { openGame, settleGame } from "../../../packages/contracts/src/game-session";
import { planKey } from "../../../packages/contracts/src/plan";
import { readBoundedCorpusFile } from "../../../packages/runtime/src/corpus";
import { mulberry32 } from "../../../packages/starchess-core/src";
import { EVALUATION_VERSION, evaluatePosition } from "../../../packages/starchess-ml/src/evaluation";
import { comparePlans } from "../../../packages/starchess-ml/src/projections";
import { loadFrozenModel, type FrozenMlModel } from "../../../packages/starchess-ml/src/model";
import { replyScenarios, select, strategicShortlist, type Plan } from "../../../packages/starchess-ml/src/search";
import { TUTORIAL_PLANNING_PROFILE } from "../../../packages/starchess-ml/src/tactics";
import type { CorpusGame } from "./arena-corpus";
import { snapshotContext, tutorialOpeningForSeed } from "./panel";
import { loadTrainingCandidate } from "./train-history";

export async function readVerifiedCorpus(directory: string) {
  const manifest = JSON.parse(new TextDecoder().decode(await readBoundedCorpusFile(join(directory, "complete.json"), 8192)));
  assert(Number.isSafeInteger(manifest.shards) && manifest.shards > 0 && manifest.shards <= 16);
  assert(Number.isSafeInteger(manifest.games) && manifest.games > 0 && manifest.games <= 6144);
  const games: CorpusGame[] = [];
  let remaining = 128 * 1024 * 1024;
  for (let i = 0; i < manifest.shards; i++) {
    const shard = await readBoundedCorpusFile(join(directory, "verified-" + i + ".jsonl"), Math.min(remaining, 64 * 1024 * 1024));
    remaining -= shard.byteLength;
    assert.equal(createHash("sha256").update(shard).digest("hex"), manifest.digests[i], "Verified shard changed");
    for (const line of new TextDecoder().decode(shard).trim().split("\n")) {
      if (!line) continue;
      assert(line.length <= 1024 * 1024 && games.length < manifest.games);
      const game: CorpusGame = JSON.parse(line);
      assert(Array.isArray(game.frames) && game.frames.length <= 45 && Number.isSafeInteger(game.seed));
      games.push(game);
    }
  }
  assert(games.length && games.length === manifest.games && new Set(games.map(g => g.id)).size === games.length);
  return games;
}

export function auditGame(game: CorpusGame, side: "w" | "b", candidate: FrozenMlModel) {
  const seats = /^ladder:u:\d+:([\w-]+)\|([\w-]+):s\d+:([wb])$/.exec(game.id);
  assert(seats);
  const script = side === seats[3] ? seats[1] : seats[2];
  const model = script === "frozen" ? loadFrozenModel() : script === "contender" ? candidate : null;
  const opening = tutorialOpeningForSeed(game.seed);
  let session = opening.opening.session;
  const seed = Number.parseInt(opening.identity.slice(0, 8), 16);
  const rows = [];
  for (const frame of game.frames) {
    session = openGame(session).session;
    assert.deepEqual(session.snapshot, frame.snapshot);
    assert.deepEqual(session.bank, frame.bank);
    const context = snapshotContext(session, side, mulberry32(seed ^ frame.snapshot.turn));
    const baseline: Plan[] = [];
    if (model) {
      const decision = select(frame.snapshot, context, {
        propose: model.propose, evaluate: model.evaluate, onScored(plan) { baseline.push(plan); },
      }, TUTORIAL_PLANNING_PROFILE);
      assert.equal(planKey(decision.selected), planKey(frame[side]), "Decision drift");
      baseline.unshift(decision.baseline);
    } else baseline.push(...strategicShortlist(frame.snapshot, context, 4, TUTORIAL_PLANNING_PROFILE));
    const plans = [...new Map([baseline[0] ?? [], frame[side], ...baseline.slice(1)].map(p => [planKey(p), p])).values()];
    const scenarios = replyScenarios(frame.snapshot, context, TUTORIAL_PLANNING_PROFILE)
      .flatMap(({ parent, weight, bank, replies }) => replies.map(reply => ({
        parent, bank, reply, weight: Math.max(1, Math.round(weight * 100_000 / replies.length)),
      })));
    let comparisons: ReturnType<typeof comparePlans> | null = null;
    try {
      if (scenarios.length) comparisons = comparePlans(side, plans, scenarios);
    } catch (error) {
      if (!(error instanceof Error && error.message.startsWith("Incumbent cannot"))) throw error;
    }
    const selected = planKey(frame[side]);
    const forecast = comparisons?.find(row => row?.plan === selected);
    session = settleGame(session, { w: frame.w, b: frame.b }).session;
    const next = session.phase === "terminal" ? session : openGame(session).session;
    const actual = evaluatePosition(next.snapshot, next.bank, side);
    rows.push({
      turn: frame.snapshot.turn, observation: JSON.parse(context.observationJson!), selected, scenarios, comparisons, actual,
      residual: forecast ? actual.total - forecast.points : null,
    });
  }
  if (session.phase !== "terminal") session = openGame(session).session;
  assert(session.phase === "terminal" && session.history.at(-1) === game.digest);
  return { version: EVALUATION_VERSION, id: game.id, side, script, alternatives: model ? "scored" : "strategic", rows };
}

if (import.meta.main) {
  const [directory, checkpoint, id, side = "w"] = Bun.argv.slice(2);
  assert(directory && checkpoint && (side === "w" || side === "b"), "Expected verified league directory, checkpoint, optional game ID and w/b");
  const candidate = await loadTrainingCandidate(checkpoint);
  const metadata = JSON.parse(new TextDecoder().decode(await readBoundedCorpusFile(join(directory, "complete.json"), 8192)));
  assert.deepEqual(metadata.models, { frozen: loadFrozenModel().modelId, contender: candidate.modelId });
  const games = await readVerifiedCorpus(directory);
  const game = id ? games.find(g => g.id === id) : games[0];
  assert(game, "Unknown game");
  console.log(JSON.stringify(auditGame(game, side, candidate)));
}
