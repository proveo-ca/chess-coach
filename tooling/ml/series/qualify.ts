// SPEC: _spec/ml-challenger.puml
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { readBoundedCorpusFile } from "../../../packages/runtime/src/corpus";
import { MAX_CORPUS_FILE_BYTES, isMatchHistoryGame } from "../../../packages/runtime/src/ladder/match-history";
import { pairDiffCi } from "../../../packages/runtime/src/ladder/rating";
import { decodeLadderGame, type LadderGameRecord } from "../../../packages/runtime/src/ladder/record";
import { schedule, type PairedUnit } from "../../../packages/runtime/src/ladder/schedule";
import { mulberry32 } from "../../../packages/starchess-core/src";
import { loadFrozenModel, TUTORIAL_PLANNING_PROFILE } from "../../../packages/starchess-ml/src";
import { digest, loadValue } from "./fit-value";
import { tutorialOpeningForSeed } from "./panel";
import { budgetMs, challengerId, distribute, experimentalModels, openings, playPair, positionKey, read, write } from "./population";
import { proxyIdentity } from "./refine-proxy";
import { verifyThreeWayPairing } from "./three-way-ladder";
import { loadSequence } from "./train-sequence";

export const gate = { pairs: { proxy: 200, frozen: 200, strategic: 100, naive: 50 },
  bootstrap: 6000, level: 0.95, nonInferiority: -0.05, proxyLower: 0, directEloLower: 0, budgetMs };
type Entry = { seedIndex: number; identity: string };
const shared = ["proxy", "strategic", "naive"] as const;
export function qualificationSchedule(entries: Entry[]) {
  assert(entries.length === 200 && new Set(entries.map(e => e.identity)).size === 200);
  const pair = (id: string, opp: keyof typeof gate.pairs) => {
    const seeds = entries.slice(0, gate.pairs[opp]).map(e => ({ seedIndex: e.seedIndex, split: "heldOut" as const }));
    return schedule([id, opp], { games: seeds.length, seeds }).units;
  };
  return [...pair("challenger", "frozen"), ...shared.flatMap(opp =>
    [...pair("challenger", opp), ...pair("frozen", opp)])];
}

function points(g: LadderGameRecord, seat: string) {
  assert(g.outcome && (seat === g.a || seat === g.b));
  return g.outcome.draw ? 0.5 : Number((g.outcome.winner === g.colourOfA) === (g.a === seat));
}

export function pairedDelta(rows: LadderGameRecord[], opponent: string) {
  const blocks = new Map<number, number>();
  const stats = (seat: string, sign: number) => {
    const games = rows.filter(g => [g.a, g.b].includes(seat) && [g.a, g.b].includes(opponent));
    let wins = 0, draws = 0, losses = 0;
    for (const g of games) {
      const s = points(g, seat);
      if (s === 1) wins++;
      else if (s === 0) losses++;
      else draws++;
      blocks.set(g.seedIndex, (blocks.get(g.seedIndex) ?? 0) + sign * s / 2);
    }
    return { wins, draws, losses };
  };
  const challenger = stats("challenger", 1);
  const frozen = stats("frozen", -1);
  const rng = mulberry32(43567);
  const differences = [...blocks.entries()].sort(([a], [b]) => a - b).map(x => x[1]);
  const n = differences.length;
  assert(n && rows.filter(g => g.a === opponent || g.b === opponent).length === 4 * n);
  const samples = Array.from({ length: gate.bootstrap }, () =>
    differences.reduce(sum => sum + differences[Math.floor(rng() * n)]!, 0) / n).sort((a, b) => a - b);
  const ci = [samples[149]!, samples[5850]!];
  const delta = differences.reduce((a, b) => a + b) / n;
  return { challenger, frozen, delta, ci, pass: ci[0]! > (opponent === "proxy" ? gate.proxyLower : gate.nonInferiority) };
}

export function summarizeQualification(entries: Entry[], records: LadderGameRecord[]) {
  verifyThreeWayPairing(qualificationSchedule(entries), records);
  const aborts = records.filter(g => g.status === "aborted").length;
  const fallbacks = records.filter(g => g.usedFallback).length;
  const result = { games: records.length, aborts, fallbacks };
  if (aborts || fallbacks) return { ...result, valid: false, strengthPass: false };
  const direct = pairDiffCi(records, "frozen", "challenger", { level: gate.level, bootstrap: gate.bootstrap });
  const comparisons = Object.fromEntries(shared.map(opp => [opp, pairedDelta(records, opp)]));
  const strengthPass = direct.ci[0] > gate.directEloLower && Object.values(comparisons).every(x => x.pass);
  return { ...result, valid: true, direct, comparisons, strengthPass };
}

if (import.meta.main) {
  const [history, trialFile, proxyFile, valueFile, population, out, sha, shard] = Bun.argv.slice(2);
  assert(history && trialFile && proxyFile && valueFile && population);
  const trial = await loadSequence(trialFile);
  const proxy = await loadSequence(proxyFile);
  const value = await loadValue(valueFile);
  assert(trial.split === "train" && proxy.split === "full" && trial.source === proxy.source);
  const challenger = challengerId(trial.id, value.id);
  const ids = { challenger, frozen: loadFrozenModel().modelId, trial: trial.id, value: value.id, proxy: proxyIdentity(proxy.id) };
  const workers = 10;
  if (out) {
    const manifest = JSON.parse(await read(out + "/manifest.json"));
    assert.equal(digest(manifest), sha);
    assert.deepEqual(ids, manifest.ids);
    assert.deepEqual(gate, manifest.gate);
    const models = { challenger: experimentalModels(trial.weights, value.weights, challenger).self, frozen: loadFrozenModel() };
    const file = out + "/games-" + shard + ".jsonl";
    writeFileSync(file, "", { flag: "wx", mode: 0o600 });
    for (let i = Number(shard); i < manifest.units.length; i += workers) {
      const unit: PairedUnit = manifest.units[i];
      const identity = manifest.entries.find((e: Entry) => e.seedIndex === unit.seed.seedIndex).identity;
      const head = [unit.a, unit.b].includes("challenger") ? ids.challenger : ids.frozen;
      for (const row of await playPair(unit, identity, models, proxy.weights, head, false))
        appendFileSync(file, JSON.stringify(row.record) + "\n");
    }
  } else {
    const dir = mkdtempSync(".cache/ml/qualification-");
    console.log(dir);
    const bytes = await readBoundedCorpusFile(history, MAX_CORPUS_FILE_BYTES);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), trial.source);
    const { games } = JSON.parse(new TextDecoder().decode(bytes));
    const seen = new Set<string>();
    for (const g of games) {
      assert(isMatchHistoryGame(g));
      for (const fen of g.scfens) seen.add(fen.replace(/\|U:[^|]*/g, ""));
    }
    const pop = JSON.parse(await read(population + "/manifest.json"));
    assert(pop.sequence === trial.id && pop.start === value.id);
    const seeds = JSON.parse(await read(valueFile)).seeds;
    for (const seed of [...seeds, ...pop.entries.map((e: Entry) => e.seedIndex), ...Array.from({ length: 10 }, (_, i) => 50000 + i)])
      seen.add(positionKey(tutorialOpeningForSeed(seed)));
    const entries = openings(71000, 200, seen);
    const units = qualificationSchedule(entries);
    const manifest = { gate, ids, entries, units, workers, profile: TUTORIAL_PLANNING_PROFILE,
      rng: "opening identity XOR engine turn", source: trial.source, proxyDiagnosticOnly: true };
    write(dir + "/manifest.json", manifest);
    const hash = digest(manifest);
    console.log("Predeclared", units.length, hash);
    await distribute(import.meta.path, [history, trialFile, proxyFile, valueFile, population, dir, hash], workers);
    assert.equal(digest(JSON.parse(await read(dir + "/manifest.json"))), hash);
    const rows: LadderGameRecord[] = [];
    for (let i = 0; i < workers; i++) rows.push(...(await read(dir + "/games-" + i + ".jsonl")).trim().split("\n").map(decodeLadderGame));
    for (const r of rows) assert.equal(r.provenance.modelId, [r.a, r.b].includes("challenger") ? challenger : ids.frozen);
    const report = summarizeQualification(entries, rows);
    write(dir + "/summary.json", report);
    console.log(JSON.stringify(report));
    if (!report.valid) process.exitCode = 1;
  }
}
