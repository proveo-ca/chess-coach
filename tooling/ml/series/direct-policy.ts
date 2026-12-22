// SPEC: _spec/ml-direct-policy.puml
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { planKey } from "../../../packages/contracts/src/plan";
import type { LadderSideDriver } from "../../../packages/runtime/src/ladder/drivers";
import { gate } from "../../../packages/runtime/src/ladder/gate";
import { EXPERIMENT_OPENING_VERSION } from "../../../packages/runtime/src/ladder/openings";
import type { LadderGameRecord } from "../../../packages/runtime/src/ladder/record";
import { schedule } from "../../../packages/runtime/src/ladder/schedule";
import { strategicDriver } from "../../../packages/runtime/src/ladder/strategic-script";
import type { Square } from "../../../packages/starchess-core/src/engine";
import { loadFrozenModel, planMl, TUTORIAL_PLANNING_PROFILE } from "../../../packages/starchess-ml/src";
import { directContext, planDirect } from "../../../packages/starchess-ml/src/direct-policy";
import type { Plan } from "../../../packages/starchess-ml/src/search";
import { loadDirect, stageDirect } from "../webgpu/direct";
import { runMlLadderGame } from "./ml-cc-session";
import { tryTutorialOpeningForSeed, type PanelOpening } from "./panel";
import { withPlanningDeadline } from "./stockfish-gate";
import { verifyThreeWayPairing } from "./three-way-ladder";
import { encodeSteps, fitSequence, readSplit } from "./train-sequence";

const version = "starchess.direct-policy.v1";
const direct = "direct";
const hybrid = "hybrid";
const opponents = [strategicDriver.scriptId, hybrid];
const budgetMs = 500;

export function directSchedule(seeds: number[]) {
  return opponents.flatMap(opponent => schedule([direct, opponent], {
    games: seeds.length, seeds: seeds.map(seedIndex => ({ seedIndex, split: "heldOut" as const })),
  }).units);
}

export function rateDirect(id: string, seeds: number[], records: LadderGameRecord[]) {
  verifyThreeWayPairing(directSchedule(seeds), records);
  assert(records.every(r => r.provenance.modelId === id), "Mixed direct checkpoints");
  const valid = records.every(r => r.status === "finished" && !r.usedFallback);
  const comparisons = opponents.map(baseline => {
    const games = records.filter(r => r.a === baseline || r.b === baseline);
    const draws = games.filter(r => r.outcome?.draw).length;
    const wins = games.filter(r => r.outcome && !r.outcome.draw &&
      (r.outcome.winner === r.colourOfA) === (r.a === direct)).length;
    const verdict = valid ? gate(games, { candidate: direct, baseline, kind: "superior", marginElo: 0,
      maxCandidateAbortRate: 0, minFinishedUnits: 20, level: 0.95, bootstrap: 6000 }) : null;
    return { baseline, wins, draws, losses: games.filter(r => r.outcome).length - wins - draws, verdict };
  });
  return { valid, comparisons, strengthPass: valid && comparisons.every(c => c.verdict?.decision === "pass") };
}

function openings(start: number, pairs: number, used = new Set<string>()) {
  const panel = new Map<number, PanelOpening>();
  for (let seed = start; panel.size < pairs && seed < start + 1000; seed++) {
    const entry = tryTutorialOpeningForSeed(seed);
    if (!entry || used.has(entry.identity)) continue;
    panel.set(seed, entry);
    used.add(entry.identity);
  }
  assert.equal(panel.size, pairs);
  return panel;
}

export async function measureDirect(weights: Float64Array, id: string, pairs: number, confirmation = false) {
  assert(Number.isSafeInteger(pairs) && pairs >= 1 && pairs <= 64);
  const panel = confirmation ? confirmationPanel(id, pairs) : openings(141000, pairs);
  const seeds = [...panel.keys()];
  const times: number[] = [];
  let passes = 0;
  const model = loadFrozenModel();
  const scripts: Record<string, LadderSideDriver> = {
    [direct]: {
      kind: "snapshot", scriptId: direct, recipientObservation: true,
      plan(snapshot, { observationJson, side }) {
        const start = performance.now();
        const actions = planDirect(observationJson!, weights, snapshot.mines?.filter(m => m.color !== side).map(m => m.at));
        const elapsed = performance.now() - start;
        times.push(elapsed);
        if (!actions.length) passes++;
        return { actions };
      },
    },
    [hybrid]: {
      kind: "snapshot", scriptId: hybrid, recipientObservation: true,
      plan(snapshot, context) {
        return { actions: planMl(snapshot, context, model, TUTORIAL_PLANNING_PROFILE) };
      },
    },
    [strategicDriver.scriptId]: strategicDriver,
  };
  for (const [name, driver] of Object.entries(scripts)) {
    assert(driver.kind === "snapshot");
    scripts[name] = { ...driver, plan: (snapshot, ctx) =>
      withPlanningDeadline(ctx.side, budgetMs, () => driver.plan(snapshot, ctx)) };
  }
  const records: LadderGameRecord[] = [];
  for (const unit of directSchedule(seeds)) {
    for (const half of [0, 1] as const) records.push(await runMlLadderGame(unit, half, {
      scripts, mlBudgetMs: budgetMs, provenance: { modelId: id },
      openingSource: { version: EXPERIMENT_OPENING_VERSION, load: seed => panel.get(seed)!.opening },
    }, [hybrid]));
  }
  times.sort((a, b) => a - b);
  const { strengthPass, ...rating } = rateDirect(id, seeds, records);
  return { ...rating, confirmation, arenaPass: confirmation && strengthPass, records,
    hybrid: { revision: "ml-cc-v1", id: model.modelId }, openings: [...panel.values()].map(({ seedIndex, identity }) =>
      ({ seedIndex, identity })), decisions: times.length, passes, p95Ms: times[Math.ceil(0.95 * times.length) - 1],
    maxMs: times.at(-1) };
}

type Decision = { observation: string; target: Plan; visibleMines?: Square[] };
type Game = { decisions: Decision[]; truncated?: boolean };

export function confirmationStart(id: string) {
  assert(/^[a-f0-9]{64}$/.test(id));
  return 1_000_000 + Number.parseInt(id.slice(0, 7), 16) * 1000;
}

function confirmationPanel(id: string, pairs: number) {
  const used = new Set<string>();
  openings(141000, 64, used);
  openings(143000, 48, used);
  openings(145000, 32, used);
  return openings(confirmationStart(id), pairs, used);
}

async function distill() {
  const used = new Set([...openings(141000, 64).values()].map(x => x.identity));
  const panel = openings(143000, 48, used);
  const model = loadFrozenModel();
  const training: Game[] = [], validation: Game[] = [];
  const digest = createHash("sha256").update(model.modelId);
  for (const [seedIndex, entry] of panel) {
    const held = training.length >= 80;
    for (const opponent of ["mirror", strategicDriver.scriptId]) {
      const { units } = schedule(["teacher", opponent], {
        games: 1, seeds: [{ seedIndex, split: held ? "heldOut" : "train" }],
      });
      const decisions: Decision[] = [];
      const driver = (scriptId: string): LadderSideDriver => ({
        kind: "snapshot", scriptId, recipientObservation: true,
        plan(snapshot, ctx) {
          const actions = planMl(snapshot, ctx, model, TUTORIAL_PLANNING_PROFILE);
          const observation = ctx.observationJson!;
          const lit = new Set<string>();
          for (const cell of JSON.parse(observation).cells) if (cell.visibility === "lit") lit.add(cell.square);
          const visibleMines = snapshot.mines?.filter(m => m.color !== ctx.side && lit.has(m.at)).map(m => m.at);
          decisions.push({ observation, target: actions, visibleMines });
          return { actions };
        },
      });
      const half = (training.length + validation.length) % 4 < 2 ? 0 : 1;
      const record = await runMlLadderGame(units[0]!, half, {
        scripts: { teacher: driver("teacher"), mirror: driver("mirror"), [strategicDriver.scriptId]: strategicDriver },
        openingSource: { version: EXPERIMENT_OPENING_VERSION, load: () => entry.opening },
      }, ["teacher", "mirror"]);
      assert(record.status === "finished" && !record.usedFallback, JSON.stringify(record.abort));
      digest.update(JSON.stringify([seedIndex, opponent, half, decisions]));
      (held ? validation : training).push({ decisions });
    }
    console.log("Teacher games", training.length + validation.length);
  }
  return { training, validation, source: digest.digest("hex"), replay: { teacher: model.modelId, openings: panel.size } };
}

export async function trainDirect(path: string, pairs: number) {
  const { training, validation, source, replay } = path === "--distill" ? await distill() : await readSplit(path);
  const train = training.filter(game => !game.truncated);
  const held = validation.filter(game => !game.truncated);
  let rows = 0;
  function encode(games: Game[]) {
    const decisions = games.flatMap(game => game.decisions);
    const samples = decisions.map(({ observation, target, visibleMines }) => {
      const steps = encodeSteps(directContext(observation, visibleMines), target);
      for (const sample of steps) rows += sample.rows.length;
      assert(rows <= 850_000, "Direct policy training row budget exceeded");
      return steps;
    });
    return { samples: samples.flat(), decisions, excluded: samples.filter(s => !s.length).length };
  }
  const data = encode(train);
  const check = encode(held);
  assert(data.samples.length && check.samples.length);
  let bestLoss = Infinity;
  let selectedEpoch = 0;
  let weights = new Float64Array();
  const { curve } = fitSequence(data.samples, check.samples, 9, (entry, params) => {
    console.log(entry);
    if (entry.validation !== null && entry.validation < bestLoss) {
      bestLoss = entry.validation;
      selectedEpoch = entry.epoch;
      weights = params.slice();
    }
  });
  assert(selectedEpoch > 0);
  const payload = { version, source, params: Array.from(weights) };
  assert(weights.every(Number.isFinite));
  const id = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  mkdirSync(".cache/ml", { recursive: true });
  const dir = mkdtempSync(".cache/ml/direct-policy-");
  const write = (name: string, value: unknown) => writeFileSync(dir + "/" + name + ".json", JSON.stringify(value),
    { flag: "wx", mode: 0o600 });
  write("checkpoint", { ...payload, id });
  const matched = check.decisions.filter(({ observation, target, visibleMines }) =>
    planKey(planDirect(observation, weights, visibleMines)) === planKey(target)).length;
  const metrics = { id, replay, curve, selectedEpoch, rows, training: { games: train.length, decisions: data.decisions.length,
    excluded: data.excluded }, validation: { games: held.length, decisions: check.decisions.length,
    excluded: check.excluded, matched } };
  write("training", metrics);
  console.log(dir, metrics);
  const arena = await measureDirect(weights, id, pairs);
  write("arena", { version, id, ...arena });
  if (arena.valid) {
    stageDirect(".cache/ml", JSON.stringify({ ...payload, id }), id);
    console.log("STARC_DIRECT_ID=" + id + " pnpm --dir apps/starchess dev --mode direct --port 5184");
  }
  return arena;
}

if (import.meta.main && Bun.argv[2] === "--confirm") {
  const [, , , id, count = "32"] = Bun.argv;
  const { checkpoint } = loadDirect(".cache/ml", id!);
  const arena = await measureDirect(Float64Array.from(JSON.parse(checkpoint).params), id!, +count, true);
  const dir = mkdtempSync(".cache/ml/direct-confirm-");
  writeFileSync(dir + "/arena.json", JSON.stringify({ version, id, ...arena }), { flag: "wx", mode: 0o600 });
  console.log(dir, JSON.stringify({ arenaPass: arena.arenaPass, comparisons: arena.comparisons }));
  if (!arena.arenaPass) process.exitCode = 1;
} else if (import.meta.main) {
  const [, , history, count = "8"] = Bun.argv;
  assert(history && Number.isSafeInteger(+count) && +count >= 1 && +count <= 64,
    "Expected Review export path or --distill and 1–64 paired openings per opponent");
  const result = await trainDirect(history, +count);
  console.log(JSON.stringify(result.comparisons));
  if (!result.valid) process.exitCode = 1;
}
