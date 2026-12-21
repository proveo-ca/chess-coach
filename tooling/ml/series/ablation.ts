// SPEC: _spec/ml-challenger.puml
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { openGame, settleGame } from "../../../packages/contracts/src/game-session";
import { pairDiffCi } from "../../../packages/runtime/src/ladder/rating";
import { decodeLadderGame, type LadderGameRecord } from "../../../packages/runtime/src/ladder/record";
import { schedule, type PairedUnit } from "../../../packages/runtime/src/ladder/schedule";
import { mulberry32 } from "../../../packages/starchess-core/src";
import { loadFrozenModel, planMl, TUTORIAL_PLANNING_PROFILE, type FrozenMlModel } from "../../../packages/starchess-ml/src";
import artifact from "../../../packages/starchess-ml/src/frozen-model.json";
import { decodeFrozenWeights } from "../../../packages/starchess-ml/src/model";
import { createPolicyProposer } from "../../../packages/starchess-ml/src/policy";
import { digest, loadValue } from "./fit-value";
import { snapshotContext, tutorialOpeningForSeed } from "./panel";
import {
  challengerId, distribute, experimentalModels, openings, playPair, read, reservedOpenings, write, type Entry,
} from "./population";
import { gate, qualificationSchedule, summarizeQualification } from "./qualify";
import { proxyIdentity } from "./refine-proxy";
import { verifyThreeWayPairing } from "./three-way-ladder";
import { loadSequence } from "./train-sequence";

export const variants = ["reply", "value", "combined", "refit-value", "refit-combined", "expanded"] as const;
type Variant = typeof variants[number];
const screening = { variants, pairs: 24, selection: "highest direct score, ties in listed order" };
const workers = 8;
const warmupTurns = 5;

export function expandedModel() {
  const base = loadFrozenModel();
  return { ...base, expanded: true, propose: createPolicyProposer(decodeFrozenWeights(artifact), undefined, { expanded: true }),
    modelId: digest(["starchess.expanded.v1", base.modelId, TUTORIAL_PLANNING_PROFILE]) };
}

export function ablationModels(sequence: Awaited<ReturnType<typeof loadSequence>>,
  start: Awaited<ReturnType<typeof loadValue>>, refit: Awaited<ReturnType<typeof loadValue>>) {
  assert.equal(sequence.split, "train");
  const base = loadFrozenModel();
  const models = (value: typeof start) =>
    experimentalModels(sequence.weights, value.weights, challengerId(sequence.id, value.id));
  const original = models(start);
  const updated = models(refit);
  return {
    frozen: base, reply: original.policy, value: original.value, combined: original.self,
    "refit-value": updated.value, "refit-combined": updated.self,
    expanded: expandedModel(),
  };
}

export function screeningSchedule(entries: Entry[]) {
  assert(entries.length === screening.pairs && new Set(entries.map(x => x.identity)).size === screening.pairs);
  const seeds = entries.map(e => ({ seedIndex: e.seedIndex, split: "heldOut" as const }));
  return variants.flatMap(id => schedule([id, "frozen"], { games: seeds.length, seeds }).units);
}

export function summarizeScreening(entries: Entry[], rows: LadderGameRecord[]) {
  verifyThreeWayPairing(screeningSchedule(entries), rows);
  assert(rows.every(r => r.status === "finished" && r.outcome && !r.usedFallback), "Invalid screening games");
  const comparisons = variants.map(id => {
    const games = rows.filter(g => [g.a, g.b].includes(id));
    const wins = games.filter(g => !g.outcome!.draw && (g.outcome!.winner === g.colourOfA) === (g.a === id)).length;
    const draws = games.filter(g => g.outcome!.draw).length;
    const result = pairDiffCi(games, "frozen", id, { bootstrap: gate.bootstrap, level: gate.level });
    assert.equal(result.finishedUnits, entries.length);
    return { id, wins, draws, losses: games.length - wins - draws, points: wins + draws / 2, ...result };
  });
  const selected = comparisons.reduce((a, b) => a.points >= b.points ? a : b).id;
  return { games: rows.length, comparisons, selected, diagnosticOnly: true };
}

const modelFor = (unit: Pick<PairedUnit, "a" | "b">, models: Record<string, FrozenMlModel>) => {
  const id = [unit.a, unit.b].find(s => s !== "frozen" && models[s]) ?? "frozen";
  return models[id]!.modelId;
};

function warmup(entry: Entry, models: Record<string, FrozenMlModel>) {
  const opening = tutorialOpeningForSeed(entry.seedIndex);
  assert.equal(opening.identity, entry.identity);
  let session = opening.opening.session;
  for (let i = 0; i < warmupTurns && session.phase !== "terminal"; i++) {
    session = openGame(session).session;
    if (session.phase === "terminal") break;
    const plan = (side: "w" | "b", model: FrozenMlModel) =>
      planMl(session.snapshot, snapshotContext(session, side, mulberry32(i)), model, TUTORIAL_PLANNING_PROFILE);
    session = settleGame(session, { w: plan("w", models.challenger!), b: plan("b", models.frozen!) }).session;
  }
}

async function results(directory: string, count: number, models: Record<string, FrozenMlModel>) {
  assert(Number.isSafeInteger(count) && count > 0 && count <= 9);
  const rows: LadderGameRecord[] = [];
  for (let i = 0; i < count; i++) {
    const lines = (await read(directory + "/games-" + i + ".jsonl")).trim().split("\n");
    rows.push(...lines.map(decodeLadderGame));
  }
  for (const row of rows) assert.equal(row.provenance.modelId, modelFor(row, models));
  return rows;
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  const completed = args[0] === "--from-screen" ? args[1] : undefined;
  const [history, trialFile, proxyFile, startFile, population, stage = "screen", out, sha, rank] = args.slice(completed ? 2 : 0);
  assert(history && trialFile && proxyFile && startFile && population);
  const trial = await loadSequence(trialFile);
  const proxy = await loadSequence(proxyFile);
  assert(proxy.split === "full" && proxy.source === trial.source);
  const start = await loadValue(startFile);
  const refit = await loadValue(population + "/value.json");
  const arms = ablationModels(trial, start, refit);
  const modelIds = Object.fromEntries(Object.entries(arms).map(([id, m]) => [id, m.modelId]));
  assert(new Set(Object.values(modelIds)).size === variants.length + 1);
  const inputs = { trial: trial.id, proxy: proxyIdentity(proxy.id), value: start.id, refit: refit.id, source: trial.source };
  const common = { inputs, modelIds, workers, screening, gate, profile: TUTORIAL_PLANNING_PROFILE, proxyDiagnosticOnly: true };
  const seats = (selection?: Variant): Record<string, FrozenMlModel> =>
    selection ? { challenger: arms[selection], frozen: arms.frozen } : arms;
  const run = async (entries: Entry[], units: PairedUnit[], selection?: Variant) => {
    const dir = mkdtempSync(".cache/ml/" + (selection ? "qualification-" : "ablation-"));
    console.log(dir);
    const models = seats(selection);
    const ids = selection ? {
      challenger: models.challenger!.modelId, frozen: arms.frozen.modelId, trial: trial.id,
      value: selection.startsWith("refit-") ? refit.id : start.id, proxy: inputs.proxy,
    } : modelIds;
    const manifest = { ...common, ids, entries, units, selection: selection ?? null, population: digest(pop),
      ...(selection ? { warmup: pop.entries[0], warmupTurns } : {}) };
    write(dir + "/manifest.json", manifest);
    const hash = digest(manifest);
    console.log("Predeclared", units.length, hash);
    await distribute(import.meta.path, [history, trialFile, proxyFile, startFile, population,
      selection ? "qualify" : "screen", dir, hash], workers);
    assert.equal(digest(JSON.parse(await read(dir + "/manifest.json"))), hash);
    return { dir, rows: await results(dir, workers, models) };
  };
  const pop = JSON.parse(await read(population + "/manifest.json"));
  assert(pop.sequence === trial.id && pop.start === start.id && pop.source === trial.source && pop.studentId === arms.combined.modelId);
  assert(pop.reserved.length === 208 && pop.entries.length === 12 && pop.seeds.length >= 5);
  const report = JSON.parse(await read(population + "/value.json"));
  assert(report.parent === arms.combined.modelId && report.challenger === arms["refit-combined"].modelId &&
    report.games === 2 * pop.units.length && report.sequence === trial.id);
  if (out) {
    assert(rank && /^[0-7]$/.test(rank));
    const manifest = JSON.parse(await read(out + "/manifest.json"));
    assert.equal(digest(manifest), sha);
    assert.deepEqual(manifest.inputs, inputs);
    assert.deepEqual(manifest.modelIds, modelIds);
    assert.equal(manifest.population, digest(pop));
    assert.equal((manifest.selection ? "qualify" : "screen"), stage);
    const models = seats(manifest.selection);
    if (manifest.selection) warmup(manifest.warmup, models);
    const file = out + "/games-" + rank + ".jsonl";
    writeFileSync(file, "", { flag: "wx", mode: 0o600 });
    for (let i = Number(rank); i < manifest.units.length; i += workers) {
      const unit: PairedUnit = manifest.units[i];
      const entry = manifest.entries.find((e: Entry) => e.seedIndex === unit.seed.seedIndex);
      for (const row of await playPair(unit, entry.identity, models, proxy.weights, modelFor(unit, models), false))
        appendFileSync(file, JSON.stringify(row.record) + "\n");
    }
  } else {
    assert.equal(stage, "screen");
    const excluded = await reservedOpenings(history, trial.source, pop.seeds, [...pop.reserved, ...pop.entries]);
    const development = openings(82000, screening.pairs, excluded);
    const heldOut = openings(83000, gate.pairs.frozen, excluded);
    const resume = async (dir: string) => {
      const manifest = JSON.parse(await read(dir + "/manifest.json"));
      assert.deepEqual(manifest, { ...common, workers: manifest.workers, ids: modelIds,
        entries: development, units: screeningSchedule(development), selection: null, population: digest(pop) });
      return { dir, rows: await results(dir, manifest.workers, arms) };
    };
    const dev = completed ? await resume(completed) : await run(development, screeningSchedule(development));
    const summary = summarizeScreening(development, dev.rows);
    if (completed) assert.deepEqual(summary, JSON.parse(await read(dev.dir + "/summary.json")));
    else write(dev.dir + "/summary.json", summary);
    console.log(JSON.stringify(summary));
    const final = await run(heldOut, qualificationSchedule(heldOut), summary.selected);
    const result = summarizeQualification(heldOut, final.rows);
    write(final.dir + "/summary.json", result);
    console.log(JSON.stringify(result));
    if (!result.valid) process.exitCode = 1;
    else if (!result.strengthPass) process.exitCode = 2;
  }
}
