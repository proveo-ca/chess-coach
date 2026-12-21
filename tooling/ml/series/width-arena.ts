// SPEC: _spec/ml-expanded-learning.puml
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { decodeLadderGame, type LadderGameRecord } from "../../../packages/runtime/src/ladder/record";
import { schedule } from "../../../packages/runtime/src/ladder/schedule";
import { TUTORIAL_PLANNING_PROFILE, type FrozenMlModel } from "../../../packages/starchess-ml/src";
import { expandedPanels, verifyFinished, warmup } from "./expanded-arena";
import { loadExpandedModels } from "./expanded-model";
import { digest } from "./fit-value";
import { learnedAdditions, LEARNED_PROPOSALS, verifyProposalTrial } from "./learned-proposals";
import { budgetMs, distribute, openings, playPair, read, write, type Entry } from "./population";
import { gate, pairedDelta } from "./qualify";
import { proxyIdentity } from "./refine-proxy";
import { widthModels } from "./search-width";
import { verifyThreeWayPairing } from "./three-way-ladder";
import { loadSequence } from "./train-sequence";

const variants = ["adaptive", "fixed8", "calibrated", "learned"] as const;
type Variant = typeof variants[number];
type ModelIds = Record<Variant | "frozen", string>;
const pairs = 24;
const workers = 3;

export function verifyWidthFit(fit: unknown, report: Record<string, unknown>) {
  const { validation, ...calibration } = report;
  assert(validation && typeof validation === "object");
  assert.equal(digest(fit), digest(calibration), "Width fit changed after calibration");
}

export function widthSchedule(entries: Entry[]) {
  assert(entries.length === pairs && new Set(entries.map(e => e.identity)).size === pairs);
  const seeds = entries.map(({ seedIndex }) => ({ seedIndex, split: "heldOut" as const }));
  return variants.flatMap(id => schedule([id, "frozen"], { games: pairs, seeds }).units);
}

const arm = ({ a, b }: { a: string; b: string }) => (a === "frozen" ? b : a) as Variant;
type Sample = { id: Variant; slots: number; ms: number };

export function widthSummary(entries: Entry[], ids: ModelIds, rows: LadderGameRecord[], samples: Sample[]) {
  verifyThreeWayPairing(widthSchedule(entries), rows);
  verifyFinished(rows);
  assert.equal(new Set(Object.values(ids)).size, variants.length + 1);
  for (const row of rows) assert.equal(row.provenance.modelId, ids[arm(row)]);
  for (const s of samples) assert(variants.includes(s.id) && Number.isInteger(s.slots) &&
    s.slots >= 1 && s.slots <= 8 && Number.isFinite(s.ms) && s.ms >= 0);
  const matched = (id: Variant, alias: string) => rows.filter(g => arm(g) === id)
    .map(g => ({ ...g, a: g.a === id ? alias : "control", b: g.b === id ? alias : "control" }));
  const control = matched("adaptive", "frozen");
  const comparisons = variants.map(id => {
    const { challenger, delta, ci } = pairedDelta([...matched(id, "challenger"), ...control], "control");
    const widths = samples.filter(s => s.id === id);
    const windows = rows.reduce((sum, row) => sum + (arm(row) === id ? row.windows : 0), 0);
    assert(windows > 0 && widths.length === windows, "Incomplete proposal telemetry for " + id);
    const costs = widths.map(s => s.ms).sort((a, b) => a - b);
    return { id, ...challenger, delta, ci, calls: widths.length,
      meanSlots: widths.reduce((sum, s) => sum + s.slots, 0) / widths.length,
      eightSlots: widths.filter(s => s.slots === 8).length, proposalP95Ms: costs[Math.ceil(0.95 * costs.length) - 1] };
  });
  return { diagnosticOnly: true, games: rows.length, records: digest(rows), telemetry: digest(samples), comparisons };
}

function instrument(model: FrozenMlModel, id: Variant, samples: Sample[]): FrozenMlModel {
  return { ...model, propose(...args) {
    const start = performance.now();
    const result = model.propose(...args);
    samples.push({ id, slots: result.length, ms: performance.now() - start });
    return result;
  } };
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  const [history, proxyFile, trained, population, oldScreen, oldGate, trialFile, fitFile, dir, sha, shard] = args;
  assert((args.length === 8 || args.length === 11) && history && proxyFile && trained && population &&
    oldScreen && oldGate && trialFile && fitFile, "Expected six expanded Arena inputs, training sequence and fit.json");
  const { frozen, full } = await loadExpandedModels(trained);
  const sequence = dir ? await loadSequence(trialFile) : (await verifyProposalTrial(history, trialFile)).sequence;
  const fit = JSON.parse(await read(fitFile, 65536));
  if (!dir) verifyWidthFit(fit, JSON.parse(await read(join(dirname(fitFile), "summary.json"), 65536)));
  const training = JSON.parse(await read(trained + "/summary.json"));
  assert(sequence.split === "train" && sequence.source === training.source && fit.source === training.source);
  assert.equal(fit.modelId, full.modelId);
  assert.equal(fit.version, "starchess.search-width.v1");
  const beam = digest([sequence.id, LEARNED_PROPOSALS]);
  const arms = widthModels(full, fit.cutoff, learnedAdditions(sequence.weights), beam);
  const ids = Object.fromEntries(Object.entries({ frozen, ...arms }).map(([id, m]) => [id, m.modelId])) as ModelIds;
  if (dir) {
    assert(shard && Number.isInteger(Number(shard)) && Number(shard) >= 0 && Number(shard) < workers);
    const manifest = JSON.parse(await read(dir + "/manifest.json"));
    assert.equal(digest(manifest), sha);
    assert.deepEqual(manifest.ids, ids);
    assert.equal(manifest.fit, digest(fit));
    assert.equal(manifest.beam, beam);
    warmup(manifest.warmup, arms.learned, frozen);
    const units = widthSchedule(manifest.entries);
    const samples: Sample[] = [];
    const file = dir + "/games-" + shard + ".jsonl";
    writeFileSync(file, "", { flag: "wx", mode: 0o600 });
    for (let i = Number(shard); i < units.length; i += workers) {
      const unit = units[i]!;
      const id = arm(unit);
      const identity = manifest.entries.find((e: Entry) => e.seedIndex === unit.seed.seedIndex).identity;
      const models = { frozen, [id]: instrument(arms[id], id, samples) };
      for (const { record } of await playPair(unit, identity, models, sequence.weights, ids[id], false))
        appendFileSync(file, JSON.stringify(record) + "\n");
    }
    write(dir + "/timing-" + shard + ".json", samples);
  } else {
    const proxy = await loadSequence(proxyFile);
    assert(proxy.split === "full" && proxy.source === sequence.source);
    const { excluded, pop } = await expandedPanels(history, sequence.source, proxyIdentity(proxy.id), population, oldScreen, oldGate);
    const confirmation = openings(100000, 200, excluded);
    const entries = openings(110000, pairs, excluded);
    const manifest = { version: "starchess.width-arena.v1", diagnosticOnly: true, ids, beam, fit: digest(fit),
      source: sequence.source, training: digest(training), reservedConfirmation: digest(confirmation),
      warmup: pop.entries[0], entries, units: widthSchedule(entries), workers, budgetMs, profile: TUTORIAL_PLANNING_PROFILE,
      bootstrap: gate.bootstrap, level: gate.level, comparison: "paired score delta against adaptive on common Frozen starts" };
    const out = mkdtempSync(".cache/ml/width-arena-");
    write(out + "/manifest.json", manifest);
    console.log(out, digest(manifest));
    await distribute(import.meta.path, [...args, out, digest(manifest)], workers);
    assert.equal(digest(JSON.parse(await read(out + "/manifest.json"))), digest(manifest));
    const rows: LadderGameRecord[] = [];
    const samples: Sample[] = [];
    for (let i = 0; i < workers; i++) {
      rows.push(...(await read(out + "/games-" + i + ".jsonl")).trim().split("\n").map(decodeLadderGame));
      samples.push(...JSON.parse(await read(out + "/timing-" + i + ".json")));
    }
    const summary = widthSummary(entries, ids, rows, samples);
    write(out + "/summary.json", summary);
    console.log(JSON.stringify(summary));
  }
}
