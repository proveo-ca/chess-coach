// SPEC: _spec/ml-expanded-learning.puml, _spec/ml-blind-trial.puml
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { openGame, settleGame } from "../../../packages/contracts/src/game-session";
import { pairDiffCi } from "../../../packages/runtime/src/ladder/rating";
import { decodeLadderGame, type LadderGameRecord } from "../../../packages/runtime/src/ladder/record";
import { schedule, type PairedUnit } from "../../../packages/runtime/src/ladder/schedule";
import { mulberry32 } from "../../../packages/starchess-core/src";
import { loadFrozenModel, planMl, TUTORIAL_PLANNING_PROFILE, type FrozenMlModel } from "../../../packages/starchess-ml/src";
import { loadExpandedModels } from "./expanded-model";
import { digest } from "./fit-value";
import { snapshotContext, tutorialOpeningForSeed } from "./panel";
import { distribute, openings, playPair, positionKey, read, reservedOpenings, write, type Entry } from "./population";
import { confirmationGate, gate, pairedDelta, qualificationSchedule, summarizeQualification } from "./qualify";
import { proxyIdentity } from "./refine-proxy";
import { verifyThreeWayPairing } from "./three-way-ladder";
import { loadSequence } from "./train-sequence";

const eligible = ["human", "teacher", "curriculum", "combined", "adaptive", "full"] as const;
type Selection = typeof eligible[number];
export const variants = ["expanded", ...eligible] as const;
type Variant = typeof variants[number];
const protocol = {
  version: "starchess.expanded-arena.v1", workers: 8, warmupTurns: 5, gate,
  screenPairs: 24, variants, eligible, selectionRule: "highest direct points among eligible, ties in listed order",
  profile: TUTORIAL_PLANNING_PROFILE, proxyDiagnosticOnly: true,
};
type Inputs = {
  modelIds: Record<Variant | "frozen", string>;
  source: string; training: string; population: string; previousScreen: string; previousGate: string;
  proxy: string; warmup: Entry; heldOut: string;
};

export function expandedSchedule(entries: Entry[]) {
  assert.equal(entries.length, protocol.screenPairs);
  assert.equal(new Set(entries.map(e => e.identity)).size, entries.length);
  const seeds = entries.map(e => ({ seedIndex: e.seedIndex, split: "heldOut" as const }));
  return variants.flatMap(id => schedule([id, "frozen"], { games: seeds.length, seeds }).units);
}

function score(games: LadderGameRecord[], id: string) {
  const wins = games.filter(g => !g.outcome!.draw && (g.outcome!.winner === g.colourOfA) === (g.a === id)).length;
  const draws = games.filter(g => g.outcome!.draw).length;
  const points = wins + draws / 2;
  return { wins, draws, losses: games.length - wins - draws, points, score: points / games.length };
}

export function verifyFinished(rows: LadderGameRecord[]) {
  for (const row of rows) {
    assert(row.status === "finished" && row.outcome && !row.abort && !row.usedFallback, "Invalid game");
    assert.equal(row.outcome.draw, row.outcome.winner === null);
    for (const side of Object.values(row.perSide)) assert(!side.fallbacks && !side.timeouts && !side.rejections);
  }
}

export function summarizeExpandedScreen(entries: Entry[], rows: LadderGameRecord[]) {
  verifyThreeWayPairing(expandedSchedule(entries), rows);
  verifyFinished(rows);
  const gamesFor = (id: Variant) => rows.filter(g => [g.a, g.b].includes(id));
  const comparisons = variants.map(id => {
    const games = gamesFor(id);
    const result = pairDiffCi(games, "frozen", id, { bootstrap: gate.bootstrap, level: gate.level });
    assert.equal(result.finishedUnits, entries.length);
    return { id, ...score(games, id), ...result };
  });
  const marginal = (id: Selection, baseline: Variant) => {
    const againstFrozen = (variant: Variant, alias: string) => gamesFor(variant).map(g => ({
      ...g, a: g.a === variant ? alias : "control", b: g.b === variant ? alias : "control",
    }));
    const { delta, ci } = pairedDelta([...againstFrozen(id, "challenger"), ...againstFrozen(baseline, "frozen")], "control");
    return { id, baseline, delta, ci };
  };
  const deltas = [...eligible.map(id => marginal(id, "expanded")), marginal("teacher", "human"),
    marginal("curriculum", "human"), marginal("combined", "teacher"), marginal("combined", "curriculum"), marginal("full", "combined")];
  const points = (id: Selection) => comparisons.find(c => c.id === id)!.points;
  const selected = eligible.reduce((a, b) => points(a) >= points(b) ? a : b);
  return { games: rows.length, comparisons, deltas, selected, diagnosticOnly: true, records: digest(rows) };
}

export function screenManifest(inputs: Inputs, entries: Entry[]) {
  const { modelIds } = inputs;
  assert.deepEqual(Object.keys(modelIds).sort(), ["frozen", ...variants].sort());
  assert.equal(modelIds.frozen, loadFrozenModel().modelId);
  assert.equal(new Set(Object.values(modelIds)).size, variants.length + 1);
  const { warmup, modelIds: ids, ...hashes } = inputs;
  for (const hash of [...Object.values(ids), ...Object.values(hashes), warmup.identity]) assert.match(hash, /^[0-9a-f]{64}$/);
  return { ...protocol, ...inputs, selection: null, entries, units: expandedSchedule(entries) };
}
type Screen = ReturnType<typeof screenManifest>;

export function gateManifest(screen: Screen, records: string, selection: Selection, entries: Entry[]) {
  assert.equal(digest(entries), screen.heldOut);
  const ids = { frozen: screen.modelIds.frozen, challenger: screen.modelIds[selection], proxy: screen.proxy };
  return { ...screen, ids, selection, entries, units: qualificationSchedule(entries), screen: digest(screen), screenRecords: records };
}
type Qualification = ReturnType<typeof gateManifest>;

const confirmationVersion = "starchess.expanded-confirmation.v2";

export function confirmationManifest(original: Qualification, records: string, entries: Entry[]) {
  assert.equal(original.version, protocol.version);
  assert.match(records, /^[0-9a-f]{64}$/);
  const reserved = new Set(original.entries.map(entry => entry.identity));
  assert(entries.every(entry => !reserved.has(entry.identity)), "Original opening reused");
  assert(entries.every((entry, i) => entry.seedIndex === 100000 + i), "Unexpected confirmation seed");
  return { ...original, version: confirmationVersion, gate: confirmationGate, entries, heldOut: digest(entries),
    parent: { manifest: digest(original), records }, units: qualificationSchedule(entries, "confirmation") };
}

function modelId(unit: Pick<PairedUnit, "a" | "b">, manifest: Screen | Qualification) {
  if (manifest.selection) return [unit.a, unit.b].includes("challenger") ? manifest.ids.challenger : manifest.ids.frozen;
  return manifest.modelIds[(unit.a === "frozen" ? unit.b : unit.a) as Variant];
}

async function results(directory: string) {
  const rows: LadderGameRecord[] = [];
  for (let i = 0; i < protocol.workers; i++) {
    const lines = (await read(directory + "/games-" + i + ".jsonl")).trim().split("\n");
    rows.push(...lines.map(decodeLadderGame));
  }
  return rows;
}

function summarizeScreen(manifest: Screen, rows: LadderGameRecord[]) {
  for (const row of rows) assert.equal(row.provenance.modelId, modelId(row, manifest));
  return { ...summarizeExpandedScreen(manifest.entries, rows), manifest: digest(manifest) };
}

export function summarizeGate(manifest: Qualification, rows: LadderGameRecord[]) {
  for (const row of rows) assert.equal(row.provenance.modelId, modelId(row, manifest));
  const result = summarizeQualification(manifest.entries, rows,
    manifest.version === confirmationVersion ? "confirmation" : "initial");
  const meta = { selection: manifest.selection, ids: manifest.ids, manifest: digest(manifest), records: digest(rows) };
  if (!("direct" in result)) return { ...meta, ...result };
  verifyFinished(rows);
  const direct = rows.filter(r => [r.a, r.b].includes("challenger") && [r.a, r.b].includes("frozen"));
  assert.equal(result.direct.finishedUnits, gate.pairs.frozen);
  return { ...meta, ...result, direct: { ...result.direct, ...score(direct, "challenger") } };
}

async function verifyOriginal(directory: string) {
  const manifest: Qualification = JSON.parse(await read(directory + "/manifest.json"));
  const evidence = JSON.parse(await read(directory + "/screen.json"));
  const { source, training, population, previousScreen, previousGate, proxy, warmup, heldOut, modelIds } = manifest;
  const screen = screenManifest({ source, training, population, previousScreen, previousGate, proxy, warmup, heldOut, modelIds },
    evidence.manifest.entries);
  assert.deepEqual(evidence.manifest, screen);
  assert.equal(evidence.rows.length, screen.units.length * 2);
  const dev = summarizeScreen(evidence.manifest, evidence.rows.map((r: unknown) => decodeLadderGame(JSON.stringify(r))));
  assert.deepEqual(manifest, gateManifest(evidence.manifest, dev.records, dev.selected, manifest.entries));
  const summary = summarizeGate(manifest, await results(directory));
  assert(summary.valid && "direct" in summary, "Aborted or fallback qualification");
  assert.deepEqual(summary, JSON.parse(await read(directory + "/summary.json")));
  const starts = new Set<string>();
  for (const e of [warmup, ...screen.entries, ...manifest.entries]) {
    assert(Number.isSafeInteger(e.seedIndex) && e.seedIndex >= 0);
    const opening = tutorialOpeningForSeed(e.seedIndex);
    assert.equal(e.identity, opening.identity);
    const key = positionKey(opening);
    assert(!starts.has(key), "Opening reuse");
    starts.add(key);
  }
  return { manifest, summary, starts };
}

export async function verifyExpandedQualification(directory: string) {
  const manifest: Qualification = JSON.parse(await read(directory + "/manifest.json"));
  if (manifest.version !== confirmationVersion) return verifyOriginal(directory);
  const original = await verifyOriginal(directory + "/original");
  assert.deepEqual(manifest, confirmationManifest(original.manifest, original.summary.records, manifest.entries));
  for (const entry of manifest.entries) {
    assert(Number.isSafeInteger(entry.seedIndex) && entry.seedIndex >= 100000);
    const opening = tutorialOpeningForSeed(entry.seedIndex);
    assert.equal(entry.identity, opening.identity);
    const key = positionKey(opening);
    assert(!original.starts.has(key), "Opening reuse");
    original.starts.add(key);
  }
  const summary = summarizeGate(manifest, await results(directory));
  assert(summary.valid && "direct" in summary, "Aborted or fallback confirmation");
  assert.deepEqual(summary, JSON.parse(await read(directory + "/summary.json")));
  return { manifest, summary, starts: original.starts };
}

export function warmup(entry: Entry, challenger: FrozenMlModel, frozen: FrozenMlModel) {
  const opening = tutorialOpeningForSeed(entry.seedIndex);
  assert.equal(opening.identity, entry.identity);
  let session = opening.opening.session;
  for (let i = 0; i < protocol.warmupTurns && session.phase !== "terminal"; i++) {
    session = openGame(session).session;
    if (session.phase === "terminal") break;
    const plan = (side: "w" | "b", model: FrozenMlModel) =>
      planMl(session.snapshot, snapshotContext(session, side, mulberry32(i)), model, TUTORIAL_PLANNING_PROFILE);
    session = settleGame(session, { w: plan("w", challenger), b: plan("b", frozen) }).session;
  }
}

const readManifest = async (dir: string) => JSON.parse(await read(dir + "/manifest.json"));

export async function expandedPanels(history: string, source: string, proxyId: string,
  population: string, previousScreen: string, previousGate: string) {
  const pop = await readManifest(population);
  const oldScreen = await readManifest(previousScreen);
  const oldGate = await readManifest(previousGate);
  assert(pop.source === source && pop.reserved.length === 208 && pop.entries.length === 12 && pop.seeds.length === 40);
  for (const old of [oldScreen, oldGate]) {
    assert(old.population === digest(pop) && old.inputs.source === source && old.inputs.proxy === proxyId);
    assert.equal(old.modelIds.frozen, loadFrozenModel().modelId);
  }
  assert(oldScreen.entries.length === 24 && oldGate.entries.length === 200 && oldGate.ids.challenger === oldScreen.modelIds.expanded);
  const excluded = await reservedOpenings(history, source, pop.seeds,
    [...pop.reserved, ...pop.entries, ...oldScreen.entries, ...oldGate.entries]);
  openings(91000, protocol.screenPairs, excluded);
  openings(92000, gate.pairs.frozen, excluded);
  const development = openings(95000, protocol.screenPairs, excluded);
  const heldOut = openings(96000, gate.pairs.frozen, excluded);
  return { pop, oldScreen, oldGate, development, heldOut, excluded };
}

async function run(args: string[]) {
  const confirm = args[0] === "--confirm" ? args[1] : undefined;
  const completed = args[0] === "--from-screen" ? args[1] : undefined;
  const paths = args.slice(completed || confirm ? 2 : 0);
  const [history, proxyFile, trained, population, previousScreen, previousGate, out, sha, rank] = paths;
  assert(history && proxyFile && trained && population && previousScreen && previousGate);
  const proxy = await loadSequence(proxyFile);
  const training = JSON.parse(await read(trained + "/summary.json"));
  assert(proxy.split === "full" && training.source === proxy.source && training.stage === "complete");
  const arms = await loadExpandedModels(trained);
  const modelIds = Object.fromEntries(Object.entries(arms).map(([id, m]) => [id, m.modelId])) as Inputs["modelIds"];
  if (out) {
    assert(rank && /^[0-7]$/.test(rank));
    const manifest: Screen | Qualification = await readManifest(out);
    assert.equal(digest(manifest), sha);
    assert.deepEqual(manifest.modelIds, modelIds);
    assert.equal(manifest.training, digest(training));
    assert.equal(manifest.proxy, proxyIdentity(proxy.id));
    const models = manifest.selection ? { frozen: arms.frozen, challenger: arms[manifest.selection] } : arms;
    warmup(manifest.warmup, arms[manifest.selection ?? "full"], arms.frozen);
    const file = out + "/games-" + rank + ".jsonl";
    writeFileSync(file, "", { flag: "wx", mode: 0o600 });
    for (let i = Number(rank); i < manifest.units.length; i += protocol.workers) {
      const unit = manifest.units[i]!;
      const entry = manifest.entries.find(e => e.seedIndex === unit.seed.seedIndex)!;
      for (const row of await playPair(unit, entry.identity, models, proxy.weights, modelId(unit, manifest), false))
        appendFileSync(file, JSON.stringify(row.record) + "\n");
    }
    return;
  }
  assert.equal(paths.length, 6);
  const { pop, oldScreen, oldGate, development, heldOut, excluded } = await expandedPanels(
    history, proxy.source, proxyIdentity(proxy.id), population, previousScreen, previousGate);
  const screen = screenManifest({ modelIds, source: proxy.source, training: digest(training), population: digest(pop),
    previousScreen: digest(oldScreen), previousGate: digest(oldGate), proxy: proxyIdentity(proxy.id),
    warmup: pop.entries[0], heldOut: digest(heldOut) }, development);
  const play = async (manifest: Screen | Qualification, evidence?: object) => {
    const dir = mkdtempSync(".cache/ml/expanded-" + (confirm ? "confirmation-" : manifest.selection ? "gate-" : "screen-"));
    console.log(dir, manifest.units.length, digest(manifest));
    write(dir + "/manifest.json", manifest);
    if (evidence) write(dir + "/screen.json", evidence);
    if (confirm) {
      mkdirSync(dir + "/original", { mode: 0o700 });
      const shards = Array.from({ length: protocol.workers }, (_, i) => "games-" + i + ".jsonl");
      for (const file of ["manifest.json", "screen.json", "summary.json", ...shards])
        writeFileSync(dir + "/original/" + file, await read(confirm + "/" + file), { flag: "wx", mode: 0o600 });
    }
    await distribute(import.meta.path, [...paths, dir, digest(manifest)], protocol.workers);
    assert.equal(digest(await readManifest(dir)), digest(manifest));
    return dir;
  };
  if (confirm) {
    const previous = await verifyOriginal(confirm);
    assert.deepEqual(previous.manifest, gateManifest(screen, previous.manifest.screenRecords, previous.manifest.selection, heldOut));
    const manifest = confirmationManifest(previous.manifest, previous.summary.records, openings(100000, 200, excluded));
    const dir = await play(manifest);
    const summary = summarizeGate(manifest, await results(dir));
    write(dir + "/summary.json", summary);
    console.log(JSON.stringify(summary));
    if (!summary.valid) process.exitCode = 1;
    else if (!summary.strengthPass) process.exitCode = 2;
    return;
  }
  const dir = completed ?? await play(screen);
  assert.deepEqual(await readManifest(dir), screen);
  const rows = await results(dir);
  const summary = summarizeScreen(screen, rows);
  if (completed) assert.deepEqual(summary, JSON.parse(await read(dir + "/summary.json")));
  else write(dir + "/summary.json", summary);
  console.log(JSON.stringify(summary));
  const manifest = gateManifest(screen, summary.records, summary.selected, heldOut);
  const qualification = await play(manifest, { manifest: screen, rows });
  const result = summarizeGate(manifest, await results(qualification));
  write(qualification + "/summary.json", result);
  console.log(JSON.stringify(result));
  if (!result.valid) process.exitCode = 1;
  else if (!result.strengthPass) process.exitCode = 2;
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  if (args[0] === "--verify") {
    assert(args[1] && args.length === 2);
    const { summary } = await verifyExpandedQualification(args[1]);
    console.log(JSON.stringify(summary));
    if (!summary.strengthPass) process.exitCode = 2;
  } else await run(args);
}
