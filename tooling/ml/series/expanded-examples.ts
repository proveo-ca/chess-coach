// SPEC: _spec/ml-expanded-learning.puml
import assert from "node:assert/strict";
import { planKey } from "../../../packages/contracts/src/plan";
import { replayMatchHistoryGame } from "../../../packages/runtime/src/ladder/match-history";
import type { ScFenSnapshot } from "../../../packages/starchess-core/src/engine";
import { loadFrozenModel, TUTORIAL_PLANNING_PROFILE as profile, type MlPlanningContext } from "../../../packages/starchess-ml/src";
import { preparePolicy } from "../../../packages/starchess-ml/src/policy";
import { prepareSearch, replyScenarios, scorePlan, type Plan } from "../../../packages/starchess-ml/src/search";
import { snapshotContext } from "./panel";
import type { readSplit } from "./train-sequence";

export function expandedPool(snapshot: ScFenSnapshot, context: MlPlanningContext) {
  const { parent, incumbent, proposalPool, defense } = prepareSearch(snapshot, context, profile);
  let plans: Plan[] = [];
  let strategic = 0;
  const policy = preparePolicy([parent, context, incumbent, proposalPool], {
    expanded: true,
    onPool(rows, count) {
      plans = rows.map(row => row.plan);
      strategic = count;
    },
  });
  if (!policy) return;
  return { ...policy, strategic, plans, parent, context, defense };
}

export type Pool = NonNullable<ReturnType<typeof expandedPool>>;
export type Example = Pick<Pool, "input" | "choose" | "strategic"> & {
  keys: string[];
  targets: number[];
};

export function example({ input, choose, strategic, plans }: Pool, targets: number[]): Example {
  return { input, choose, strategic, keys: plans.map(planKey), targets };
}

export function projectedBest(scores: (number | null)[]) {
  const valid = scores.flatMap(score => score === null ? [] : [score]);
  if (valid.length < 2) return [];
  assert(valid.every(Number.isFinite), "Invalid projection");
  const peak = Math.max(...valid);
  const best = scores.flatMap((value, i) => value !== null && peak - value <= 1e-9 ? [i] : []);
  return best.length === valid.length ? [] : best;
}

export function project({ parent, context, plans, defense }: Pool) {
  const scenarios = replyScenarios(parent, context, profile);
  if (!scenarios.length) return [];
  const { evaluate } = loadFrozenModel();
  const scores = plans.map(plan => scorePlan(plan, context.side, scenarios, evaluate, profile, defense?.mineAt));
  return projectedBest(scores);
}

export const WINDOWS_PER_GAME = 4;

export function projectionWindows(n: number) {
  const count = Math.min(n, WINDOWS_PER_GAME);
  return new Set(Array.from({ length: count }, (_, i) => Math.floor(n * (i + 0.5) / count)));
}

type Split = Awaited<ReturnType<typeof readSplit>>;
export function historyExamples(entries: Split["training"], progress = (_games: number, _rows: number) => {}) {
  const human: Example[] = [];
  const teacher: Example[] = [];
  const counts = { games: entries.length, decisions: 0, rows: 0, empty: 0, projected: 0, uninformative: 0, tied: 0 };
  entries.forEach(({ game, decisions }, index) => {
    const side = game.playerColor;
    const windows = projectionWindows(decisions.length);
    let step = 0;
    replayMatchHistoryGame(game, (session, plans) => {
      const current = step++;
      const decision = decisions[current]!;
      const context = snapshotContext(session, side, () => 0.5);
      assert.equal(context.observationJson, decision.observation);
      const key = planKey(decision.target);
      assert.equal(planKey(plans[side]), key);
      counts.decisions++;
      const pool = expandedPool(session.snapshot, context);
      if (!pool) {
        counts.empty++;
        return;
      }
      counts.rows += pool.plans.length;
      assert(counts.rows <= 850_000, "Expanded training row budget exceeded");
      const item = example(pool, []);
      const target = item.keys.indexOf(key);
      if (target >= 0) item.targets.push(target);
      human.push(item);
      if (!windows.has(current)) return;
      counts.projected++;
      const targets = project(pool);
      if (!targets.length) counts.uninformative++;
      else {
        if (targets.length > 1) counts.tied++;
        teacher.push({ ...item, targets });
      }
    }, { onSpecialsUsedDifference() {} });
    assert.equal(step, decisions.length);
    progress(index + 1, counts.rows);
  });
  return { human, teacher, counts };
}
