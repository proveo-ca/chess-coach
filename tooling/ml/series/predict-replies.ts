// SPEC: _spec/ml-challenger.puml
import assert from "node:assert/strict";
import { replayMatchHistoryGame, type MatchHistoryGame } from "../../../packages/runtime/src/ladder/match-history";
import { parseScFen, placementToMap } from "../../../packages/starchess-core/src";
import { classicalRewriteCoordinatesAfterB } from "../../../packages/starchess-core/src/engine";
import { opponentModel } from "../../../packages/starchess-ml/src/opponent";
import { replyScenarios, type Plan } from "../../../packages/starchess-ml/src/search";
import { TUTORIAL_PLANNING_PROFILE } from "../../../packages/starchess-ml/src/tactics";
import { snapshotContext } from "./panel";
import { loadSequence, readSplit } from "./train-sequence";

export function december(g: MatchHistoryGame) {
  return "endedAt" in g && typeof g.endedAt === "string" && g.endedAt.startsWith("2026-12-");
}

export function gasAttack(plan: Plan) {
  return plan.some(a => a.kind === "stimStep" && a.timing === "B" &&
    plan.some(b => b.kind === "classical" && b.from === a.to && b.to?.[0] !== b.from[0]));
}

export function promotionTarget(plan: Plan, action: Plan[number]) {
  if (!action.promotion) return undefined;
  return action.timing === "C" ? classicalRewriteCoordinatesAfterB(plan, action)?.to ?? action.to : action.to;
}

export function compareReplies(games: MatchHistoryGame[], weights: Float64Array) {
  const predict = opponentModel(weights);
  const counter = () => ({ actual: 0, strategic: 0, mixture: 0 });
  const counts = { promotions: counter(), visible: counter(), remembered: counter(), unseen: counter(),
    winsWithPromotion: counter(), gasAttacks: counter(), mines: counter() };
  let decisions = 0;
  const costs: number[][] = [[], []];
  for (const game of games) {
    const human = game.playerColor, defender = human === "w" ? "b" : "w";
    replayMatchHistoryGame(game, (session, plans, ply) => {
      const ctx = snapshotContext(session, defender, () => 0.5);
      const replies = [undefined, predict].map((model, index) => {
        const start = performance.now();
        const scenarios = replyScenarios(session.snapshot, ctx, TUTORIAL_PLANNING_PROFILE, model);
        costs[index]!.push(performance.now() - start);
        return scenarios.flatMap(s => s.replies);
      });
      decisions++;
      function tally(count: ReturnType<typeof counter>, test: (plan: Plan) => boolean) {
        count.actual++;
        count.strategic += Number(replies[0]!.some(test));
        count.mixture += Number(replies[1]!.some(test));
      }
      const actual = plans[human];
      if (gasAttack(actual)) tally(counts.gasAttacks, gasAttack);
      const mine = (plan: Plan) => plan.some(a => a.kind === "spiderMine");
      if (mine(actual)) tally(counts.mines, mine);
      const after = placementToMap(parseScFen(game.scfens[ply + 1]!).placement);
      for (const action of actual) {
        const to = promotionTarget(actual, action);
        if (!to || after.get(to)?.type !== action.promotion || after.get(to)?.color !== human) continue;
        const matched = (plan: Plan) => plan.some(a => promotionTarget(plan, a) === to);
        const from = actual.find(a => a.kind === "stimStep" && a.to === action.from)?.from ?? action.from;
        const obs = session.recipients[defender].observation;
        const visible = obs.cells.some(c => c.square === from && c.visibility !== "unknown" && c.piece?.color === human);
        const memory = obs.beliefs.runners.some(g => g.possible.includes(from));
        tally(counts.promotions, matched);
        tally(visible ? counts.visible : memory ? counts.remembered : counts.unseen, matched);
        if (game.result === "win") tally(counts.winsWithPromotion, matched);
      }
    }, { onSpecialsUsedDifference() {} });
  }
  return { games: games.length, decisions, counts, latencyMs: costs.map(times => {
    times.sort((a, b) => a - b);
    return { p95: times[Math.floor(times.length * 0.95)], max: times.at(-1), timeouts: times.filter(t => t > 500).length };
  }) };
}

if (import.meta.main) {
  const data = await readSplit(Bun.argv[2]!);
  const trial = await loadSequence(Bun.argv[3]!);
  assert(trial.source === data.source && trial.split === "train");
  const group = (entries: typeof data.training) => entries.map(x => x.game).filter(december);
  const reports = [group([...data.training, ...data.repeated]), group(data.validation)].map(games => compareReplies(games, trial.weights));
  console.log(JSON.stringify({ id: trial.id, prior: reports[0], heldOut: reports[1] }, null, 2));
}
