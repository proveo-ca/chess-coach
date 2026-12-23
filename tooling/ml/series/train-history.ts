// SPEC: _spec/ml-architecture-series.puml
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { inflateRawSync } from "node:zlib";
import { injectedCandidateRow, planKey } from "../../../packages/contracts/src/plan";
import { readBoundedCorpusFile } from "../../../packages/runtime/src/corpus";
import {
  isMatchHistoryGame, MAX_CORPUS_FILE_BYTES, MAX_CORPUS_GAMES, replayMatchHistoryGame,
  type MatchHistoryGame,
} from "../../../packages/runtime/src/ladder/match-history";
import { mulberry32, scOutcome, type ScFenSnapshot } from "../../../packages/starchess-core/src";
import frozen from "../../../packages/starchess-ml/src/frozen-model.json";
import { decodeFrozenWeights, decodePolicyBytes, loadFrozenModel } from "../../../packages/starchess-ml/src/model";
import { createPolicyProposer, type encodePolicyPlans } from "../../../packages/starchess-ml/src/policy";
import { encodeRankingInput, type RankingInput } from "../../../packages/starchess-ml/src/ranker";
import { select } from "../../../packages/starchess-ml/src/search";
import { TUTORIAL_PLANNING_PROFILE } from "../../../packages/starchess-ml/src/tactics";
import { epochOrders, policyBytes, Ranker } from "../ranker";
import { snapshotContext } from "./panel";
import { runTrainingArena } from "./training-arena";
import { TrainingHealth, type Coverage, type Validation } from "./training-health";

type Sample = RankingInput & { teacher: number; injected: boolean };
type Decision = {
  snapshot: ScFenSnapshot;
  context: ReturnType<typeof snapshotContext>;
  seed: number;
  target: string;
};
type Rows = ReturnType<typeof encodePolicyPlans>;
const hash = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

export function chronologicalGames(input: unknown, health: TrainingHealth) {
  assert(input && typeof input === "object" && "games" in input && Array.isArray(input.games), "Expected a Review export");
  assert(input.games.length <= MAX_CORPUS_GAMES, "Too many games");
  health.inputGames = input.games.length;
  const ordered: { game: MatchHistoryGame; ended: number }[] = [];
  for (const game of input.games) {
    assert(isMatchHistoryGame(game), "Malformed match history game");
    if (game.result === "draw") {
      health.draws++;
      continue;
    }
    const ended = "endedAt" in game && typeof game.endedAt === "string" ? Date.parse(game.endedAt) : NaN;
    assert(Number.isFinite(ended), "Missing completion date");
    ordered.push({ game, ended });
  }
  const distinct = new Map<string, MatchHistoryGame>();
  for (const { game } of ordered.sort((a, b) => a.ended - b.ended)) {
    const queues = game.resolves.map(step => step.queue.map(({ seq: _seq, ...action }) =>
      Object.keys(action).sort().map(key => [key, action[key]])));
    const identity = hash(JSON.stringify([game.scfens, queues]));
    if (distinct.has(identity)) health.duplicates++;
    else distinct.set(identity, game);
  }
  assert(distinct.size >= 2, "Need two or more distinct decisive games");
  health.holdoutGames = Math.ceil(distinct.size / 5);
  return [...distinct.values()];
}

export function labelWinner(
  rows: Rows, originalCount: number, target: ReturnType<typeof injectedCandidateRow>,
  observation: string, coverage: Coverage,
): Sample | undefined {
  coverage.decisions++;
  const index = rows.findIndex(row => row.key === target?.key);
  if (index >= 0) {
    coverage.expanded++;
    if (index < originalCount) coverage.original++;
  }
  const candidates = rows.map(row => row.row);
  if (!target || candidates.length === 0 || (index >= 0 && candidates.length === 1)) {
    coverage.excluded++;
    return;
  }
  const injected = index < 0;
  if (injected) coverage.injected++;
  const teacher = injected ? candidates.push(target.row) - 1 : index;
  return { ...encodeRankingInput(observation, candidates), teacher, injected };
}

function harvest(games: MatchHistoryGame[], health: TrainingHealth, directory: string) {
  const samples: Sample[] = [];
  const heldOut: Sample[] = [];
  const decisions: Decision[] = [];
  const weights = decodeFrozenWeights(frozen);
  for (const [index, game] of games.entries()) {
    health.stage = `replay of game ${index + 1} / ${games.length}`;
    const winner = game.result === "win" ? game.playerColor : game.playerColor === "w" ? "b" : "w";
    const seat = game.result === "win" ? "player" : "opponent";
    const coverage = { ...health[seat] };
    const validation = index >= games.length - health.holdoutGames;
    const result = replayMatchHistoryGame(game, (session, plans, ply) => {
      const seed = 20261215 + index * 256 + ply;
      const context = snapshotContext(session, winner, mulberry32(seed));
      let rows: Rows = [];
      let originalCount = 0;
      const propose = createPolicyProposer(weights, undefined, {
        expanded: true,
        onPool(pool, count) {
          rows = pool;
          originalCount = count;
        },
      });
      select(session.snapshot, context, { propose, evaluate: loadFrozenModel().evaluate }, TUTORIAL_PLANNING_PROFILE);
      const target = injectedCandidateRow(plans[winner], winner);
      const sample = labelWinner(rows, originalCount, target, context.observationJson!, coverage);
      if (sample) (validation ? heldOut : samples).push(sample);
      if (validation) decisions.push({ snapshot: session.snapshot, context, seed, target: planKey(plans[winner]) });
    });
    assert(result.truncatedAt === null, `Replay drift in game ${index + 1} at ply ${result.truncatedAt}`);
    assert(result.session.phase === "terminal" && scOutcome(result.session.snapshot)?.winner === winner,
      `Game ${index + 1} has no matching engine result`);
    health[seat] = coverage;
    health.verifiedGames++;
    health.automaticEvents += result.automatic;
    health.publish(directory, `Replayed ${index + 1} / ${games.length} games`);
  }
  assert(samples.length && heldOut.length, "Both splits need rankable decisions");
  return { samples, heldOut, decisions };
}

function validationMetrics(model: Ranker, validation: Sample[]) {
  let loss = 0;
  let naturalHits = 0;
  let naturalCount = 0;
  let injectedHits = 0;
  for (const sample of validation) {
    const { logits } = model.forward(sample);
    const peak = Math.max(...logits);
    const hit = Number(logits.indexOf(peak) === sample.teacher);
    if (sample.injected) injectedHits += hit;
    else {
      naturalCount++;
      naturalHits += hit;
    }
    loss += peak + Math.log(logits.reduce((total, logit) => total + Math.exp(logit - peak), 0)) - logits[sample.teacher]!;
  }
  assert(Number.isFinite(loss), "Non-finite validation loss");
  return { validationLoss: loss / validation.length, naturalHits, naturalCount, injectedHits,
    injectedCount: validation.length - naturalCount };
}

function train(samples: Sample[], publish: (model: Ranker, loss: number) => void) {
  const model = new Ranker();
  const initial = decodeFrozenWeights(frozen);
  for (const key of ["stateWeights", "actionWeights", "output", "bias"] as const) model[key].set(initial[key]);
  for (const order of epochOrders(samples.length)) {
    const loss = order.reduce((sum, index) => sum + model.train(samples[index]!), 0) / samples.length;
    assert(Number.isFinite(loss), "Non-finite training loss");
    publish(model, loss);
  }
  return model;
}

function measurePlay(decisions: Decision[], model: Ranker): Validation {
  const counts = { decisions: decisions.length, originalSelected: 0, expandedFrozenSelected: 0,
    proposed: 0, scored: 0, selected: 0 };
  const baseline = loadFrozenModel();
  const expanded = createPolicyProposer(decodeFrozenWeights(frozen), undefined, { expanded: true });
  for (const { snapshot, context, seed, target } of decisions) {
    const input = () => ({ ...context, rng: mulberry32(seed) });
    const original = select(snapshot, input(), baseline, TUTORIAL_PLANNING_PROFILE);
    const wider = select(snapshot, input(), { ...baseline, propose: expanded }, TUTORIAL_PLANNING_PROFILE);
    counts.originalSelected += Number(planKey(original.selected) === target);
    counts.expandedFrozenSelected += Number(planKey(wider.selected) === target);
    const propose = createPolicyProposer(model, undefined, {
      expanded: true,
      onPool(rows) { counts.proposed += Number(rows.some(row => row.key === target)); },
    });
    const trained = select(snapshot, input(), {
      propose, evaluate: baseline.evaluate,
      onScored(plan) { counts.scored += Number(planKey(plan) === target); },
    }, TUTORIAL_PLANNING_PROFILE);
    counts.selected += Number(planKey(trained.selected) === target);
  }
  return counts;
}

const checkpointVersion = "starchess.expanded-adjutant.v1";
const candidateId = (policyId: string) => hash(JSON.stringify(["expanded", policyId, frozen.valueId]));

export async function loadTrainingCandidate(file: string) {
  const bytes = await readBoundedCorpusFile(file, 2 * 1024 * 1024);
  const saved = JSON.parse(new TextDecoder().decode(bytes));
  assert(saved.version === checkpointVersion && saved.featureVersion === frozen.featureVersion, "Unexpected checkpoint format");
  assert.equal(saved.valueId, frozen.valueId, "Unexpected value model");
  assert.deepEqual(saved.valueCoefficients, frozen.valueCoefficients, "Value weights changed");
  const unpacked = inflateRawSync(Buffer.from(saved.policyF64leDeflate, "base64"), {
    maxOutputLength: policyBytes(decodeFrozenWeights(frozen)).byteLength,
  });
  const policyId = hash(unpacked);
  assert.equal(saved.policyId, policyId, "Policy digest mismatch");
  const modelId = candidateId(policyId);
  assert.equal(saved.modelId, modelId, "Model identity mismatch");
  const propose = createPolicyProposer(decodePolicyBytes(unpacked), undefined, { expanded: true });
  return { modelId, propose, evaluate: loadFrozenModel().evaluate };
}

async function checkpoint(model: Ranker, directory: string) {
  const bytes = policyBytes(model);
  const policyId = hash(bytes);
  const modelId = candidateId(policyId);
  const file = join(directory, "candidate.json");
  const artifact = { ...frozen, version: checkpointVersion, modelId, policyId,
    policyF64leDeflate: Buffer.from(Bun.deflateSync(bytes)).toString("base64") };
  writeFileSync(file, JSON.stringify(artifact, null, 2) + "\n", { mode: 0o600 });
  const loaded = await loadTrainingCandidate(file);
  assert.equal(loaded.modelId, modelId);
  return loaded;
}

export async function trainHistory(path: string, directory: string, pairs: number) {
  const health = new TrainingHealth();
  health.requestedPairs = pairs;
  health.publish(directory, "Reading history");
  try {
    const bytes = await readBoundedCorpusFile(path, MAX_CORPUS_FILE_BYTES);
    health.sourceSha256 = hash(bytes);
    const games = chronologicalGames(JSON.parse(new TextDecoder().decode(bytes)), health);
    const { samples, heldOut, decisions } = harvest(games, health, directory);
    for (const label of ["player", "opponent"] as const) {
      const { original, expanded, decisions, injected, excluded } = health[label];
      console.log(`${label} · original ${original}/${decisions} · expanded ${expanded}/${decisions} · added ${injected} · excluded ${excluded}`);
    }
    health.stage = "validation training";
    const trial = train(samples, (model, loss) => {
      const metrics = validationMetrics(model, heldOut);
      health.epochs.push({ loss, ...metrics });
      health.publish(directory, `Epoch ${health.epochs.length} · loss ${loss.toFixed(3)} · validation ${metrics.validationLoss.toFixed(3)}`);
    });
    health.publish(directory, "Checking held-out play");
    health.validation = measurePlay(decisions, trial);
    const { proposed, scored, selected } = health.validation;
    console.log(`Held-out play · ${decisions.length} decisions · ${proposed} generated · ${scored} scored · ${selected} selected`);
    health.stage = "training on all games";
    const final = train([...samples, ...heldOut], (_, loss) => {
      health.finalLoss.push(loss);
      health.publish(directory, `All games · epoch ${health.finalLoss.length} · loss ${loss.toFixed(3)}`);
    });
    health.stage = "checkpoint verification";
    const model = await checkpoint(final, directory);
    health.modelId = model.modelId;
    if (pairs) {
      health.publish(directory, "Preparing Arena openings");
      const excluded = new Set(games.flatMap(game => game.scfens));
      health.arena = await runTrainingArena(model, pairs, excluded, directory, finished => {
        health.completedPairs = finished;
        health.publish(directory, `Arena · ${finished} / ${pairs} pairs`);
      });
      console.log("Arena", health.arena);
    }
    health.status = "complete";
    health.publish(directory, "Training complete");
    return health;
  } catch (error) {
    health.status = "failed";
    health.failure = failureReason(error);
    health.publish(directory, `Failed during ${health.stage}`);
    throw error;
  }
}

function failureReason(error: unknown) {
  if (error instanceof SyntaxError) return "Invalid JSON";
  if (!(error instanceof Error)) return "Unexpected error";
  if (error.message.includes("needs promotion")) return "Missing promotion in a simulated plan";
  if (error.message.startsWith("Corpus:")) return "Unreadable or oversized history";
  if (error.message.startsWith("Match history:")) return "Invalid opening or recorded action";
  if (error.name === "AssertionError") return error.message.split("\n")[0]!.slice(0, 120);
  return "See the terminal for error details";
}

if (import.meta.main) {
  const { values } = parseArgs({ args: Bun.argv.slice(2), options: {
    "match-history": { type: "string" }, pairs: { type: "string", default: "40" },
  } });
  const input = values["match-history"];
  assert(input, "Usage: pnpm ml:train --match-history <export.json> [--pairs 40]");
  const pairs = Number(values.pairs);
  assert(Number.isInteger(pairs) && pairs >= 0 && pairs <= 512, "Expected 0 to 512 Arena pairs");
  const cache = join(import.meta.dir, "../../../.cache/ml");
  mkdirSync(cache, { recursive: true });
  const directory = mkdtempSync(join(cache, "training-"));
  console.log("Training health", join(directory, "health.html"));
  await trainHistory(input, directory, pairs);
}
