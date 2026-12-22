// SPEC: _spec/ml-human-proxy.puml, _spec/ml-challenger.puml, _spec/ml-cc-tracking.puml
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { readBoundedCorpusFile } from "../../../packages/runtime/src/corpus";
import type { LadderSideDriver } from "../../../packages/runtime/src/ladder/drivers";
import { isMatchHistoryGame, MAX_CORPUS_FILE_BYTES, MAX_CORPUS_GAMES } from "../../../packages/runtime/src/ladder/match-history";
import { EXPERIMENT_OPENING_VERSION } from "../../../packages/runtime/src/ladder/openings";
import { pairDiffCi } from "../../../packages/runtime/src/ladder/rating";
import type { LadderGameRecord } from "../../../packages/runtime/src/ladder/runner";
import { schedule } from "../../../packages/runtime/src/ladder/schedule";
import { naiveDriver, NAIVE_SCRIPT_ID, strategicDriver, STRATEGIC_SCRIPT_ID } from "../../../packages/runtime/src/ladder/strategic-script";
import { formatScFen, mulberry32, normalizeSnapGas } from "../../../packages/starchess-core/src";
import { loadFrozenModel, planMl, TUTORIAL_PLANNING_PROFILE, type FrozenMlModel } from "../../../packages/starchess-ml/src";
import { loadHumanProxy, proxyDriver } from "./human-proxy";
import { runMlLadderGame } from "./ml-cc-session";
import { tryTutorialOpeningForSeed, type PanelOpening } from "./panel";
import { withPlanningDeadline } from "./stockfish-gate";
import { verifyThreeWayPairing } from "./three-way-ladder";
import { loadTrainingCandidate } from "./train-history";

const proxy = "human-proxy";
const frozen = "current-frozen";
const contender = "new-training-weights";
const opponents = [frozen, contender, NAIVE_SCRIPT_ID, STRATEGIC_SCRIPT_ID] as const;
const names = {
  [proxy]: "Human Proxy", [frozen]: "Current Frozen", [contender]: "New Training Weights",
  [NAIVE_SCRIPT_ID]: "Naive", [STRATEGIC_SCRIPT_ID]: "Strategic",
};
const budgetMs = 500;
const rating = { level: 1 - 0.05 / opponents.length, bootstrap: 6000 };
type Opponent = typeof opponents[number];
type Start = Pick<PanelOpening, "seedIndex" | "identity">;
const positionKey = (scfen: string) => scfen.replace(/\|U:[^|]*/g, "");

export async function proxyOpenings(path: string, sourceSha256: string, pairs: number) {
  assert(Number.isSafeInteger(pairs) && pairs >= 1 && pairs <= 512, "Expected 1 to 512 opening pairs");
  const bytes = await readBoundedCorpusFile(path, MAX_CORPUS_FILE_BYTES);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), sourceSha256, "Proxy training history mismatch");
  const { games } = JSON.parse(new TextDecoder().decode(bytes));
  assert(Array.isArray(games) && games.length && games.length <= MAX_CORPUS_GAMES && games.every(isMatchHistoryGame),
    "Expected a Review export");
  const seen = new Set(games.flatMap(game => game.scfens.map(positionKey)));
  const panel: PanelOpening[] = [];
  for (let seed = 50000; panel.length < pairs && seed < 58000; seed++) {
    const entry = tryTutorialOpeningForSeed(seed);
    if (!entry) continue;
    const position = positionKey(formatScFen(normalizeSnapGas(entry.opening.session.snapshot)));
    if (seen.has(position)) continue;
    seen.add(position);
    panel.push(entry);
  }
  assert.equal(panel.length, pairs, "Insufficient unique proxy Arena openings");
  return panel;
}

export function proxySchedule(panel: readonly Start[]) {
  assert.equal(new Set(panel.map(entry => entry.identity)).size, panel.length, "Duplicate proxy opening");
  const seeds = panel.map(({ seedIndex }) => ({ seedIndex, split: "heldOut" as const }));
  return opponents.flatMap(id => schedule([id, proxy], { games: panel.length, seeds }).units);
}

export function summarizeProxyArena(panel: readonly Start[], records: readonly LadderGameRecord[]) {
  verifyThreeWayPairing(proxySchedule(panel), records);
  const aborts = records.filter(record => record.status === "aborted").length;
  const fallbacks = records.filter(record => record.usedFallback).length;
  const valid = !aborts && !fallbacks;
  const matchups = opponents.map(id => {
    const games = records.filter(r => r.a === id || r.b === id);
    const counts = () => ({ wins: 0, draws: 0, losses: 0, aborts: 0, fallbacks: 0 });
    const byColor = { w: counts(), b: counts() };
    const total = counts();
    for (const game of games) {
      const color = game.a === proxy ? game.colourOfA : game.colourOfA === "w" ? "b" : "w";
      for (const score of [byColor[color], total]) {
        if (game.status === "aborted") score.aborts++;
        if (game.usedFallback) score.fallbacks++;
        if (game.usedFallback || !game.outcome) continue;
        if (game.outcome.draw) score.draws++;
        else if (game.outcome.winner === color) score.wins++;
        else score.losses++;
      }
    }
    const comparison = valid && panel.length > 1 ? pairDiffCi(games, id, proxy, rating) : null;
    return { opponent: names[id], total, byColor, comparison };
  });
  return { perspective: names[proxy], pairsPerOpponent: panel.length, games: records.length, valid,
    aborts, fallbacks, rating, matchups };
}

function opponent(id: Opponent, models: Record<typeof frozen | typeof contender, FrozenMlModel>, seed: number): LadderSideDriver {
  const base = id === NAIVE_SCRIPT_ID ? naiveDriver : id === STRATEGIC_SCRIPT_ID ? strategicDriver : undefined;
  const model = id === frozen || id === contender ? models[id] : undefined;
  return {
    scriptId: id, kind: "snapshot", recipientObservation: model ? true : undefined,
    plan(snapshot, context) {
      const settings = { ...context, rng: mulberry32(seed ^ snapshot.turn) };
      return withPlanningDeadline(context.side, budgetMs, () => {
        if (model) return { actions: planMl(snapshot, settings, model, TUTORIAL_PLANNING_PROFILE) };
        assert(base?.kind === "snapshot");
        return base.plan(snapshot, settings);
      });
    },
  };
}

export async function runProxyArena(
  model: Awaited<ReturnType<typeof loadHumanProxy>> | { modelId: string; sourceSha256: string; driver: LadderSideDriver },
  candidate: FrozenMlModel,
  panel: readonly PanelOpening[],
  directory: string,
) {
  const driver = "driver" in model ? model.driver : proxyDriver(model.weights);
  assert(driver.scriptId === proxy && driver.kind === "recipient");
  const models = { [frozen]: loadFrozenModel(), [contender]: candidate };
  const units = proxySchedule(panel);
  const manifest = {
    names, budgetMs, rating, sourceSha256: model.sourceSha256, profile: TUTORIAL_PLANNING_PROFILE,
    modelIds: { [proxy]: model.modelId, [frozen]: models[frozen].modelId, [contender]: models[contender].modelId },
    openings: panel.map(({ seedIndex, identity }) => ({ seedIndex, identity })), units,
  };
  const write = (file: string, text: string) =>
    writeFileSync(join(directory, file), text, { flag: "wx", mode: 0o600 });
  write("arena-manifest.json", JSON.stringify(manifest, null, 2) + "\n");
  write("arena-games.jsonl", "");
  const records: LadderGameRecord[] = [];
  const openings = new Map(panel.map(entry => [entry.seedIndex, entry]));
  for (const [index, unit] of units.entries()) {
    const entry = openings.get(unit.seed.seedIndex)!;
    const id = opponents.find(id => unit.a === id || unit.b === id)!;
    const seed = Number.parseInt(entry.identity.slice(0, 8), 16);
    const scripts = { [proxy]: driver, [id]: opponent(id, models, seed) };
    for (const half of [0, 1] as const) {
      const record = await runMlLadderGame(unit, half, {
        scripts, mlBudgetMs: budgetMs, provenance: { modelId: model.modelId },
        openingSource: {
          version: EXPERIMENT_OPENING_VERSION,
          load(requested) {
            assert.equal(requested, entry.seedIndex);
            return entry.opening;
          },
        },
      }, Object.keys(models));
      appendFileSync(join(directory, "arena-games.jsonl"), JSON.stringify(record) + "\n");
      records.push(record);
    }
    console.log(`Human Proxy vs ${names[id]} · ${index + 1}/${units.length} pairs complete`);
  }
  const summary = summarizeProxyArena(panel, records);
  write("summary.json", JSON.stringify(summary, null, 2) + "\n");
  return summary;
}

if (import.meta.main) {
  const { values } = parseArgs({ args: Bun.argv.slice(2), options: {
    proxy: { type: "string" }, candidate: { type: "string" }, "match-history": { type: "string" },
    pairs: { type: "string", default: "10" },
  } });
  const history = values["match-history"];
  assert(values.proxy && values.candidate && history, "Expected --proxy, --candidate and --match-history");
  const model = await loadHumanProxy(values.proxy);
  const candidate = await loadTrainingCandidate(values.candidate);
  const panel = await proxyOpenings(history, model.sourceSha256, Number(values.pairs));
  const root = join(import.meta.dir, "../../../.cache/ml");
  mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(join(root, "proxy-arena-"));
  console.log("Proxy Arena", directory);
  const summary = await runProxyArena(model, candidate, panel, directory);
  console.log(JSON.stringify(summary, null, 2));
  if (!summary.valid) process.exitCode = 1;
}
