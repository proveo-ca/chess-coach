// SPEC: _spec/ml-human-proxy.puml
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { nativeIntentShape } from "../../../packages/contracts/src/native-intents";
import { injectedCandidateRow, planKey } from "../../../packages/contracts/src/plan";
import { readBoundedCorpusFile } from "../../../packages/runtime/src/corpus";
import {
  isMatchHistoryGame, MAX_CORPUS_FILE_BYTES, MAX_CORPUS_GAMES, replayMatchHistoryGame, type MatchHistoryGame,
} from "../../../packages/runtime/src/ladder/match-history";
import { parseScFen, scOutcome } from "../../../packages/starchess-core/src";
import type { Square } from "../../../packages/starchess-core/src/engine";
import frozen from "../../../packages/starchess-ml/src/frozen-model.json";
import { decodeFrozenWeights } from "../../../packages/starchess-ml/src/model";
import { encodeRankingInput, type RankingInput, type RankerWeights } from "../../../packages/starchess-ml/src/ranker";
import type { Plan } from "../../../packages/starchess-ml/src/search";
import { epochOrders, Ranker, rankerTrainingSettings } from "../ranker";
import { loadHumanProxy, proxyPool, rankProxy, saveHumanProxy } from "./human-proxy";

const hash = (input: string | Uint8Array) => createHash("sha256").update(input).digest("hex");
const MAX_ROWS = 850_000;
type Entry = { game: MatchHistoryGame; ended: number; identity: string };
type Sample = RankingInput & { teacher: number };
type Trial = { input: RankingInput; teacher: number; target: Plan; plans: Plan[] };

function readHistory(input: unknown) {
  assert(input && typeof input === "object" && "games" in input && Array.isArray(input.games), "Expected a Review export");
  assert(input.games.length <= MAX_CORPUS_GAMES, "Too many games");
  const games = new Map<string, Entry>();
  for (const game of input.games) {
    assert(isMatchHistoryGame(game), "Malformed Review game");
    assert("id" in game && typeof game.id === "string" && game.id.length > 0, "Missing game ID");
    const ended = "endedAt" in game && typeof game.endedAt === "string" ? Date.parse(game.endedAt) : NaN;
    assert(Number.isFinite(ended), "Missing completion date");
    const queues = game.resolves.map(({ queue }) => {
      assert(queue.length <= 130, "Oversized proxy action queue");
      const actions = queue.map(action => {
        assert(Object.keys(action).length <= 8, "Unexpected action fields");
        const { seq: _seq, ...intent } = action;
        const parsed = nativeIntentShape.safeParse(intent);
        assert(parsed.success, "Malformed proxy action");
        return parsed.data;
      });
      return ["w", "b"].map(side => planKey(actions.filter(a => a.color === side)));
    });
    const identity = hash(JSON.stringify([game.scfens, queues]));
    const prior = games.get(game.id);
    if (prior) {
      assert(prior.identity === identity && prior.ended === ended && prior.game.result === game.result &&
        prior.game.playerColor === game.playerColor, "Conflicting game ID");
    } else games.set(game.id, { game, ended, identity });
  }
  const ordered = [...games.values()].sort((a, b) => a.ended - b.ended);
  return { ordered, duplicates: input.games.length - ordered.length };
}

export function splitHumanGames(input: unknown, legacyHistory = false) {
  const { ordered, duplicates } = readHistory(input);
  let markerDifferences = 0, partialGames = 0, skippedResolutions = 0, observationBytes = 0;
  const eligible = ordered.map(({ game }) => {
    const side = game.playerColor;
    const expected = game.result === "draw" ? null : game.result === "win" ? side : side === "w" ? "b" : "w";
    const outcome = scOutcome(parseScFen(game.scfens.at(-1)!));
    assert(outcome && outcome.winner === expected, "Historical outcome mismatch");
    const decisions: { observation: string; target: Plan; visibleMines?: Square[] }[] = [];
    const replay = replayMatchHistoryGame(game, (session, plans) => {
      const observation = JSON.stringify(session.recipients[side].observation);
      observationBytes += Buffer.byteLength(observation);
      assert(observationBytes <= MAX_CORPUS_FILE_BYTES, "Proxy observation budget exceeded");
      const cells = session.recipients[side].observation.cells;
      const visibleMines = session.snapshot.mines?.filter(m => m.color !== side &&
        cells.some(cell => cell.square === m.at && cell.visibility === "lit")).map(m => m.at);
      decisions.push({ observation, target: plans[side], ...(visibleMines?.length && { visibleMines }) });
    }, legacyHistory ? { onSpecialsUsedDifference() { markerDifferences++; } } : undefined);
    if (replay.truncatedAt !== null) {
      assert(legacyHistory, "Proxy replay drift");
      partialGames++;
      skippedResolutions += game.resolves.length - decisions.length - replay.automatic;
    } else {
      assert(replay.session.phase === "terminal" && scOutcome(replay.session.snapshot)?.winner === expected,
        "Proxy replay outcome mismatch");
    }
    const trajectory = hash(JSON.stringify(decisions.map(d => [d.observation, planKey(d.target)])));
    return { game, decisions, trajectory, ...(replay.truncatedAt !== null && { truncated: true }) };
  });
  const validation = eligible.slice(-Math.ceil(eligible.length / 5));
  const heldOut = new Set(validation.map(entry => entry.trajectory));
  const prior = eligible.slice(0, eligible.length - validation.length);
  const training = prior.filter(entry => !heldOut.has(entry.trajectory));
  const repeated = prior.filter(entry => heldOut.has(entry.trajectory));
  assert(training.length && validation.length, "Need distinct training and validation games");
  const replay = { duplicates, completeGames: ordered.length - partialGames, partialGames, skippedResolutions, markerDifferences };
  return { training, validation, repeated, replay };
}

export function measureImitation(weights: RankerWeights, trials: Trial[]) {
  const metrics = {
    decisions: trials.length, generated: 0, top1: 0, top5: 0,
    promotion: { actual: 0, predicted: 0, sameDestination: 0 },
    stimStep: { actual: 0, predicted: 0, matched: 0 },
  };
  for (const { input, teacher, target, plans } of trials) {
    const order = rankProxy(weights, input);
    const first = plans[order[0]!]!;
    metrics.generated += Number(teacher >= 0);
    metrics.top1 += Number(order[0] === teacher);
    metrics.top5 += Number(order.slice(0, 5).includes(teacher));
    const promotion = target.filter(a => a.promotion);
    const guesses = first.filter(a => a.promotion);
    metrics.promotion.actual += Number(promotion.length > 0);
    metrics.promotion.predicted += Number(guesses.length > 0);
    metrics.promotion.sameDestination += Number(promotion.some(a => guesses.some(b => a.to === b.to)));
    const gas = (plan: Plan) => plan.some(a => a.kind === "stimStep");
    metrics.stimStep.actual += Number(gas(target));
    metrics.stimStep.predicted += Number(gas(first));
    metrics.stimStep.matched += Number(gas(first) && gas(target));
  }
  return metrics;
}

function fit(samples: Sample[], publish: (loss: number, model: Ranker) => void) {
  assert(samples.length, "No training decisions");
  const model = new Ranker();
  for (const order of epochOrders(samples.length)) {
    const loss = order.reduce((sum, i) => sum + model.train(samples[i]!), 0) / samples.length;
    assert(Number.isFinite(loss), "Invalid proxy loss");
    publish(loss, model);
  }
  return model;
}

export async function trainHumanProxy(history: string, directory: string, legacyHistory = false) {
  const report = {
    sourceSha256: "", legacyHistory, settings: rankerTrainingSettings,
    trainingGames: 0, validationGames: 0, refitOnlyGames: 0, duplicates: 0,
    completeGames: 0, partialGames: 0, skippedResolutions: 0, markerDifferences: 0,
    playerColors: { w: 0, b: 0 }, decisions: { win: 0, draw: 0, loss: 0 },
    generated: 0, injected: 0, excluded: 0, rows: 0,
    trainingLoss: [] as number[], coveredValidationLoss: [] as (number | null)[], finalLoss: [] as number[],
  };
  const publish = (stage: string, extra: object = {}) => {
    const path = join(directory, "health.json");
    writeFileSync(path + ".partial", JSON.stringify({ ...report, stage, ...extra }, null, 2) + "\n", { mode: 0o600 });
    renameSync(path + ".partial", path);
  };
  const train: Sample[] = [];
  const later: Sample[] = [];
  const trials: Trial[] = [];
  try {
    publish("reading");
    const bytes = await readBoundedCorpusFile(history, MAX_CORPUS_FILE_BYTES);
    report.sourceSha256 = hash(bytes);
    publish("replay");
    const { training, validation, repeated, replay } = splitHumanGames(JSON.parse(new TextDecoder().decode(bytes)), legacyHistory);
    Object.assign(report, replay, {
      trainingGames: training.length, validationGames: validation.length, refitOnlyGames: repeated.length,
    });
    const entries = [...training, ...repeated, ...validation];
    for (const [i, { game, decisions }] of entries.entries()) {
      const testing = i >= training.length + repeated.length;
      const side = game.playerColor;
      report.playerColors[side]++;
      for (const { observation, target } of decisions) {
        report.decisions[game.result]++;
        const pool = proxyPool(observation);
        report.rows += pool.length;
        assert(report.rows <= MAX_ROWS, "Proxy training row budget exceeded");
        const rows = pool.map(entry => entry.row);
        const key = planKey(target);
        const teacher = pool.findIndex(entry => entry.key === key);
        const input = encodeRankingInput(observation, rows);
        if (testing) trials.push({ input, teacher, target, plans: pool.map(entry => entry.plan) });
        const samples = i < training.length ? train : later;
        if (teacher >= 0) {
          report.generated++;
          samples.push({ ...input, teacher });
        } else {
          const label = injectedCandidateRow(target, side);
          if (!label) { report.excluded++; continue; }
          report.injected++;
          const extra = encodeRankingInput(observation, [label.row]);
          samples.push({ state: input.state, actions: [...input.actions, ...extra.actions], teacher: rows.length });
        }
      }
      publish("encoding");
      if ((i + 1) % 10 === 0 || i + 1 === entries.length) console.log("Human Proxy encoded", i + 1, "/", entries.length);
    }
    assert(trials.length && later.length, "No held-out proxy decisions");
    const covered = trials.filter(t => t.teacher >= 0);
    const trial = fit(train, (loss, weights) => {
      report.trainingLoss.push(loss);
      const total = covered.reduce((sum, { input, teacher }) => {
        const { logits } = weights.forward(input);
        const peak = Math.max(...logits);
        return sum + peak - logits[teacher]! + Math.log(logits.reduce((s, x) => s + Math.exp(x - peak), 0));
      }, 0);
      assert(Number.isFinite(total), "Invalid proxy validation loss");
      report.coveredValidationLoss.push(covered.length ? total / covered.length : null);
      publish("validation fit");
    });
    const imitation = {
      frozenPolicy: measureImitation(decodeFrozenWeights(frozen), trials),
      humanProxy: measureImitation(trial, trials),
    };
    const model = fit([...train, ...later], loss => { report.finalLoss.push(loss); publish("full fit", { imitation }); });
    const path = join(directory, "proxy.json");
    const modelId = saveHumanProxy(path, model, report.sourceSha256);
    assert.equal((await loadHumanProxy(path)).modelId, modelId);
    publish("complete", { imitation, modelId });
    return { ...report, imitation, modelId };
  } catch (error) {
    publish("failed");
    throw error;
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ args: Bun.argv.slice(2), options: {
    "match-history": { type: "string" }, "legacy-history": { type: "boolean", default: false },
  } });
  const history = values["match-history"];
  assert(history, "Expected --match-history <Review export>");
  const root = join(import.meta.dir, "../../../.cache/ml");
  mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(join(root, "human-proxy-"));
  console.log("Human Proxy directory", directory);
  console.log(await trainHumanProxy(history, directory, values["legacy-history"]));
}
