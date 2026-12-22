// SPEC: _spec/ml-challenger.puml, _spec/ml-cc-tracking.puml
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { readBoundedCorpusFile } from "../../../packages/runtime/src/corpus";
import type { LadderSideDriver } from "../../../packages/runtime/src/ladder/drivers";
import { MAX_CORPUS_FILE_BYTES, MAX_CORPUS_GAMES, isMatchHistoryGame } from "../../../packages/runtime/src/ladder/match-history";
import { EXPERIMENT_OPENING_VERSION } from "../../../packages/runtime/src/ladder/openings";
import { schedule, type PairedUnit } from "../../../packages/runtime/src/ladder/schedule";
import { naiveDriver, strategicDriver } from "../../../packages/runtime/src/ladder/strategic-script";
import { formatScFen, mulberry32, normalizeSnapGas } from "../../../packages/starchess-core/src";
import { loadFrozenModel, planMl, TUTORIAL_PLANNING_PROFILE, type FrozenMlModel } from "../../../packages/starchess-ml/src";
import { calibratedValue, VALUE_VERSION } from "../../../packages/starchess-ml/src/calibrated";
import { opponentModel, predictedPlans } from "../../../packages/starchess-ml/src/opponent";
import type { Plan } from "../../../packages/starchess-ml/src/search";
import type { ArenaFrame } from "./arena-corpus";
import { branchOrdering, checkedForks, digest, examples, fitValue, loadValue, splitFamilies, validateValue, type Game } from "./fit-value";
import { runMlLadderGame } from "./ml-cc-session";
import { trainingOpenings, tutorialOpeningForSeed, tryTutorialOpeningForSeed, valueCurveOpenings, type PanelOpening } from "./panel";
import { readVerifiedCorpus } from "./plan-audit";
import { withPlanningDeadline } from "./stockfish-gate";
import { loadSequence } from "./train-sequence";

export const populationSeats = ["frozen", "strategic", "policy", "value", "proxy", "narrow", "self"] as const;
export const budgetMs = 500;
export function populationSchedule(indices: number[]) {
  const seeds = indices.map(seedIndex => ({ split: "train" as const, seedIndex }));
  return populationSeats.flatMap(id => schedule(["student", id], { games: seeds.length, seeds }).units);
}

export function experimentalModels(sequence: Float64Array, weights: number[], id: string) {
  const base = loadFrozenModel();
  const predict = opponentModel(sequence);
  const evaluate = calibratedValue(weights, base.evaluate);
  return {
    policy: { ...base, predict, modelId: digest([id, "policy"]) },
    value: { ...base, evaluate, modelId: digest([id, "value"]) },
    self: { ...base, predict, evaluate, modelId: id },
  };
}

export const positionKey = (entry: PanelOpening) =>
  formatScFen(normalizeSnapGas(entry.opening.session.snapshot)).replace(/\|U:[^|]*/g, "");

export type Entry = Pick<PanelOpening, "seedIndex" | "identity">;
export async function reservedOpenings(history: string, source: string, seeds: number[], previous: Entry[]) {
  const bytes = await readBoundedCorpusFile(history, MAX_CORPUS_FILE_BYTES);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), source);
  const { games } = JSON.parse(new TextDecoder().decode(bytes));
  assert(Array.isArray(games) && games.length > 0 && games.length <= MAX_CORPUS_GAMES);
  assert(new Set(previous.map(e => e.identity)).size === previous.length);
  const seen = new Set<string>();
  for (const g of games) {
    assert(isMatchHistoryGame(g));
    for (const fen of g.scfens) seen.add(fen.replace(/\|U:[^|]*/g, ""));
  }
  for (const opening of [...trainingOpenings(), ...valueCurveOpenings().training]) seen.add(positionKey(opening));
  for (const seed of [...seeds, ...Array.from({ length: 10 }, (_, i) => 50000 + i)])
    seen.add(positionKey(tutorialOpeningForSeed(seed)));
  for (const row of previous) {
    const entry = tutorialOpeningForSeed(row.seedIndex);
    assert.equal(entry.identity, row.identity);
    seen.add(positionKey(entry));
  }
  return seen;
}

export function openings(first: number, count: number, exclude: Set<string>) {
  const entries = [];
  for (let i = first; i < first + count * 10 && entries.length < count; i++) {
    const entry = tryTutorialOpeningForSeed(i);
    if (!entry || exclude.has(positionKey(entry))) continue;
    exclude.add(positionKey(entry));
    entries.push({ seedIndex: i, identity: entry.identity });
  }
  assert.equal(entries.length, count);
  return entries;
}

export async function playPair(unit: PairedUnit, identity: string, models: Record<string, FrozenMlModel>,
  sequence: Float64Array, provenance: string, trace: boolean) {
  const entry = tutorialOpeningForSeed(unit.seed.seedIndex);
  assert.equal(entry.identity, identity);
  const seed = parseInt(identity.slice(0, 8), 16);
  const results = [];
  for (const half of [0, 1] as const) {
    const frames: ArenaFrame[] = [];
    const driver = (scriptId: string): LadderSideDriver => {
      const recipient = scriptId === "proxy" || scriptId === "narrow";
      const model = models[scriptId];
      const base = scriptId === "naive" ? naiveDriver : strategicDriver;
      assert(model || recipient || scriptId === "naive" || scriptId === "strategic");
      return {
        kind: "snapshot", scriptId, recipientObservation: model || recipient ? true : undefined,
        async plan(snapshot, ctx) {
          const context = { ...ctx, rng: mulberry32(seed ^ snapshot.turn) };
          const plan = await withPlanningDeadline(ctx.side, budgetMs, () => {
            if (recipient) return { actions: predictedPlans(ctx.observationJson!, sequence, scriptId === "proxy" ? 12 : 3)[0]! as Plan };
            if (model) return { actions: planMl(snapshot, context, model, TUTORIAL_PLANNING_PROFILE) };
            assert(base.kind === "snapshot");
            return base.plan(snapshot, context);
          });
          if (trace) {
            if (ctx.side === "w") frames.push({ snapshot, bank: ctx.bank, w: plan.actions, b: [] });
            else frames.at(-1)!.b = plan.actions;
          }
          return plan;
        },
      };
    };
    const record = await runMlLadderGame(unit, half, {
      scripts: { [unit.a]: driver(unit.a), [unit.b]: driver(unit.b) },
      mlBudgetMs: budgetMs, provenance: { modelId: provenance },
      openingSource: { version: EXPERIMENT_OPENING_VERSION, load: () => entry.opening },
    }, Object.keys(models));
    if (record.abort || record.usedFallback) console.error(record.recordId, record.abort, record.usedFallback);
    results.push({ frames, record });
  }
  return results;
}

export const read = async (file: string, limit = 4 * 1024 * 1024) =>
  new TextDecoder().decode(await readBoundedCorpusFile(file, limit));
export const write = (file: string, data: unknown) => writeFileSync(file, JSON.stringify(data, null, 2), { flag: "wx", mode: 0o600 });
export async function distribute(script: string, args: string[], workers: number) {
  const children = Array.from({ length: workers }, (_, shard) => Bun.spawn(
    [process.execPath, script, ...args, String(shard)], { stdout: "inherit", stderr: "inherit" }));
  assert((await Promise.all(children.map(x => x.exited))).every(code => code === 0));
}

export const challengerId = (sequence: string, value: string) =>
  digest(["starchess.challenger.v1", loadFrozenModel().modelId, sequence, value, TUTORIAL_PLANNING_PROFILE]);

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  const retrain = args[0] === "--retrain";
  const [history, previous, qualification] = args.slice(1, 4);
  const [corpus, forks, trial, checkpoint, out, sha, rank] = args.slice(retrain ? 4 : 0);
  assert(corpus && forks && trial && checkpoint);
  const sequence = await loadSequence(trial);
  assert(sequence.split === "train");
  const start = await loadValue(checkpoint);
  const studentId = challengerId(sequence.id, start.id);
  const workers = 8;
  if (out) {
    const manifest = JSON.parse(await read(out + "/manifest.json"));
    assert(digest(manifest) === sha && manifest.studentId === studentId && rank && /^[0-7]$/.test(rank));
    const variants = experimentalModels(sequence.weights, start.weights, studentId);
    const models = { ...variants, frozen: loadFrozenModel(), student: variants.self };
    const file = out + "/games-" + rank + ".jsonl";
    writeFileSync(file, "", { flag: "wx", mode: 0o600 });
    for (let i = Number(rank); i < manifest.units.length; i += workers) {
      const unit: PairedUnit = manifest.units[i];
      const id = manifest.entries.find((e: PanelOpening) => e.seedIndex === unit.seed.seedIndex).identity;
      for (const row of await playPair(unit, id, models, sequence.weights, studentId, true))
        appendFileSync(file, JSON.stringify(row) + "\n");
    }
  } else {
    const dir = mkdtempSync(".cache/ml/population-");
    console.log(dir);
    const league = await readVerifiedCorpus(corpus);
    const { training, validation, seeds } = splitFamilies(league);
    const branches = await checkedForks(forks, "training");
    assert.equal(branches.id, sequence.id);
    const reserved: Entry[] = [];
    if (retrain) {
      assert(history && previous && qualification);
      const old = JSON.parse(await read(previous + "/manifest.json"));
      const prior = JSON.parse(await read(qualification + "/manifest.json"));
      assert(old.studentId === studentId && prior.ids.challenger === studentId && prior.source === sequence.source);
      assert(old.entries.length === 8 && prior.entries.length === 200);
      reserved.push(...old.entries, ...prior.entries);
      assert.equal(digest([VALUE_VERSION, fitValue(examples(training)).weights]), start.id, "Unexpected base calibration");
    }
    const excluded = retrain ? await reservedOpenings(history!, sequence.source, seeds, reserved)
      : new Set(seeds.map(seed => positionKey(tutorialOpeningForSeed(seed))));
    const entries = openings(retrain ? 81000 : 61000, retrain ? 12 : 8, excluded);
    const units = populationSchedule(entries.map(e => e.seedIndex));
    const manifest = { studentId, sequence: sequence.id, start: start.id, forks: branches.hash, entries, units, workers, budgetMs,
      ...(retrain ? { reserved, seeds, epochs: 6, rate: 0.0005, source: sequence.source } : {}) };
    write(dir + "/manifest.json", manifest);
    await distribute(import.meta.path, [corpus, forks, trial, checkpoint, dir, digest(manifest)], workers);
    assert.deepEqual(JSON.parse(await read(dir + "/manifest.json")), manifest);
    const pool: Game[] = [];
    const expected = new Set(units.flatMap(u => u.games.map(g => u.unitId + ":" + g.colourOfA)));
    const scores: Record<string, number> = {};
    for (let i = 0; i < workers; i++) {
      for (const line of (await read(dir + "/games-" + i + ".jsonl", 32 * 1024 * 1024)).trim().split("\n")) {
        const { record, frames } = JSON.parse(line);
        assert(expected.delete(record.recordId) && record.status === "finished" && record.outcome && !record.usedFallback &&
          record.provenance.modelId === studentId && frames.length === record.windows);
        const opponent = record.a === "student" ? record.b : record.a;
        const white = (record.a === "student") === (record.colourOfA === "w");
        scores[opponent] = (scores[opponent] ?? 0) + (record.outcome.draw ? 0.5 : Number(white === (record.outcome.winner === "w")));
        pool.push({ frames, winner: record.outcome.winner });
      }
    }
    assert(!expected.size);
    const samples = examples([...training, ...branches.rows, ...pool]);
    const model = fitValue(samples, start.weights, manifest.epochs ?? 6, manifest.rate);
    const valueId = digest([VALUE_VERSION, model.weights]);
    const id = challengerId(sequence.id, valueId);
    const held = await checkedForks(forks, "validation");
    assert(held.id === sequence.id && !branches.rows.some(r => held.rows.some(v => v.trajectory === r.trajectory)));
    const report = { challenger: id, id: valueId, parent: studentId, sequence: sequence.id, games: pool.length, scores,
      forks: branches.rows.length, positions: samples.length, calibration: validateValue(examples(validation), model),
      ordering: branchOrdering(held.rows, model.weights), ...model };
    write(dir + "/value.json", report);
    console.log({ id, scores, positions: samples.length, ordering: report.ordering, calibration: report.calibration.network });
  }
}
