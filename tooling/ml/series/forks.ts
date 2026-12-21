// SPEC: _spec/ml-challenger.puml
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { readBoundedCorpusFile } from "../../../packages/runtime/src/corpus";
import { openGame, settleGame, type GameSession, type GamePlans } from "../../../packages/contracts/src/game-session";
import { planKey } from "../../../packages/contracts/src/plan";
import { createPlanGrammar } from "../../../packages/policy/src";
import { replayMatchHistoryGame } from "../../../packages/runtime/src/ladder/match-history";
import { mulberry32, scOutcome } from "../../../packages/starchess-core/src";
import { loadFrozenModel, planMl, TUTORIAL_PLANNING_PROFILE } from "../../../packages/starchess-ml/src";
import { evaluatePosition } from "../../../packages/starchess-ml/src/evaluation";
import { opponentModel, predictedPlans } from "../../../packages/starchess-ml/src/opponent";
import type { Plan } from "../../../packages/starchess-ml/src/search";
import type { ArenaFrame } from "./arena-corpus";
import { snapshotContext } from "./panel";
import { december } from "./predict-replies";
import { loadSequence, readSplit } from "./train-sequence";

type Side = "w" | "b";
type Branch = "recorded" | "block" | "bike" | "mine";
const other = (s: Side) => s === "w" ? "b" : "w";
export function defenses(session: GameSession, side: Side) {
  const obs = session.recipients[side].observation;
  const files = new Set<string>();
  const watch = (square: string) => {
    if (Math.abs(Number(square[1]) - (side === "w" ? 1 : 8)) <= 3) files.add(square[0]!);
  };
  for (const c of obs.cells) if (c.visibility !== "unknown" && c.piece?.color !== side && c.piece?.type === "p") watch(c.square);
  for (const ghost of obs.beliefs.runners) if (ghost.confidence >= 0.5) ghost.possible.forEach(watch);
  const options = new Map<Branch, Plan>();
  if (!files.size) return options;
  const grammar = createPlanGrammar(JSON.stringify(obs));
  const actions = grammar.next([]);
  const onFile = (at: string) => files.has(at[0]!) && Math.abs(Number(at[1]) - (side === "w" ? 1 : 8)) <= 3;
  for (const action of actions) {
    if (action.kind === "deploy" && action.timing === "B" && onFile(action.to) && action.unit === "n") {
      if (!options.has("bike")) options.set("bike", [action]);
    }
    if ((action.kind === "classical" || action.kind === "deploy" && action.timing === "B" && action.unit === "p") &&
        onFile(action.to) && !options.has("block")) options.set("block", [action]);
    if (action.kind === "spiderMine" && action.timing === "B" && onFile(action.from)) {
      const hop = grammar.next([action]).find(a => a.kind === "classical" && a.from === action.from);
      if (hop && !options.has("mine")) options.set("mine", [action, hop]);
    }
  }
  return options;
}

export function rollout(session: GameSession, initial: GamePlans, side: Side, weights: Float64Array, seed: number) {
  assert(session.phase === "opened");
  const model = { ...loadFrozenModel(), predict: opponentModel(weights) };
  const frames: ArenaFrame[] = [];
  let current = session, plans = initial;
  let immediate = 0;
  while (current.phase !== "terminal") {
    const { snapshot, bank } = current;
    frames.push({ snapshot, bank, ...plans });
    current = settleGame(current, plans).session;
    if (current.phase !== "terminal") current = openGame(current).session;
    if (frames.length === 1) immediate = evaluatePosition(current.snapshot, current.bank, side).total;
    if (current.phase === "terminal") break;
    const ctx = snapshotContext(current, side, mulberry32(seed ^ current.snapshot.turn));
    const defense = planMl(current.snapshot, ctx, model, TUTORIAL_PLANNING_PROFILE);
    const attack = predictedPlans(JSON.stringify(current.recipients[other(side)].observation), weights, 3)[0]!;
    plans = side === "w" ? { w: defense, b: attack } : { w: attack, b: defense };
  }
  const outcome = scOutcome(current.snapshot)!;
  return { immediate, winner: outcome.winner, score: outcome.draw ? 0.5 : Number(outcome.winner === side),
    frames, digest: current.history.at(-1)! };
}

export function forkDefense(session: GameSession, human: Side, plans: GamePlans, weights: Float64Array, seed: number) {
  const side = other(human);
  const choices = defenses(session, side);
  const seen = new Set([planKey(plans[side])]);
  const result = [];
  for (const [branch, plan] of [["recorded", plans[side]], ...choices] as [Branch, Plan][]) {
    if (branch !== "recorded" && seen.has(planKey(plan))) continue;
    seen.add(planKey(plan));
    const first = { ...plans, [side]: plan };
    result.push({ branch, ...rollout(session, first, side, weights, seed) });
  }
  return result;
}

export type ForkRow = ReturnType<typeof forkDefense>[number] & { trajectory: string; ply: number };

export async function forkData(directory: string, split: "training" | "validation") {
  const file = directory + "/" + split + ".jsonl";
  const raw = await readBoundedCorpusFile(file, 32 * 1024 * 1024);
  const digest = createHash("sha256").update(raw).digest("hex");
  const rows: ForkRow[] = new TextDecoder().decode(raw).trim().split("\n").filter(Boolean).map(l => JSON.parse(l));
  assert(rows.length <= 12000);
  let previous: ForkRow | undefined;
  for (const row of rows) {
    assert(/^[0-9a-f]{64}$/.test(row.trajectory) && Number.isInteger(row.ply));
    assert(row.frames.length >= 1 && row.frames.length <= 45 && [null, "w", "b"].includes(row.winner));
    if (row.branch === "recorded") previous = row;
    else assert(previous && previous.trajectory === row.trajectory && previous.ply === row.ply);
  }
  return { digest, rows };
}

export async function summarizeForks(directory: string, split: "training" | "validation") {
  const { digest, rows } = await forkData(directory, split);
  let baseline: ForkRow | undefined;
  const measures = () => ({ pairs: 0, delta: 0, immediate: 0 });
  const summary = { block: measures(), mine: measures(), bike: measures() };
  for (const row of rows) {
    if (row.branch === "recorded") { baseline = row; continue; }
    const measure = summary[row.branch];
    measure.pairs++;
    measure.delta += row.score - baseline!.score;
    measure.immediate += row.immediate - baseline!.immediate;
  }
  return { digest, summary };
}

if (import.meta.main) {
  const [history, checkpoint] = Bun.argv.slice(2);
  const directory = mkdtempSync(".cache/ml/forks-");
  console.log(directory);
  const data = await readSplit(history!);
  const trial = await loadSequence(checkpoint!);
  assert(trial.source === data.source && trial.split === "train");
  const results = [];
  for (const split of ["training", "validation"] as const) {
    const games = data[split].filter(x => december(x.game));
    writeFileSync(directory + "/" + split + ".jsonl", "", { mode: 0o600 });
    const summary = { split, games: games.length, forks: 0, branches: 0, improved: 0, tied: 0, worse: 0,
      block: 0, bike: 0, mine: 0 };
    for (const { game, trajectory } of games) {
      const seen = new Set<Branch>();
      replayMatchHistoryGame(game, (session, plans, ply) => {
        if (seen.size === 3) return;
        const options = defenses(session, other(game.playerColor));
        if (![...options.keys()].some(k => !seen.has(k))) return;
        const rows = forkDefense(session, game.playerColor, plans, trial.weights, 20261221);
        if (rows.length < 2) return;
        summary.forks++;
        for (const row of rows) {
          if (row.branch !== "recorded") {
            seen.add(row.branch);
            summary[row.branch]++;
            summary.branches++;
            const diff = row.score - rows[0]!.score;
            summary[diff > 0 ? "improved" : diff < 0 ? "worse" : "tied"]++;
          }
          appendFileSync(directory + "/" + split + ".jsonl", JSON.stringify({ trajectory, ply, ...row }) + "\n", { mode: 0o600 });
        }
      }, { onSpecialsUsedDifference() {} });
    }
    results.push({ ...summary, ...await summarizeForks(directory, split) });
    console.log(summary);
  }
  writeFileSync(directory + "/summary.json", JSON.stringify({ source: trial.source, id: trial.id, results }, null, 2));
}
