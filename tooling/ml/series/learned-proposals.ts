// SPEC: _spec/ml-expanded-learning.puml
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { decodeObservation } from "../../../packages/contracts/src";
import { planKey } from "../../../packages/contracts/src/plan";
import { validatePlanAgainstParent } from "../../../packages/runtime/src/ladder/drivers";
import { replayMatchHistoryGame } from "../../../packages/runtime/src/ladder/match-history";
import { applyCandidate } from "../../../packages/starchess-core/src";
import { TUTORIAL_PLANNING_PROFILE } from "../../../packages/starchess-ml/src";
import { safeProxyPlan } from "../../../packages/starchess-ml/src/opponent";
import { preparePolicy, PROPOSAL_COUNT } from "../../../packages/starchess-ml/src/policy";
import { EXPANDED_PROPOSAL_COUNT, expandedPlans } from "../../../packages/starchess-ml/src/proposals";
import { prepareSearch, type Plan } from "../../../packages/starchess-ml/src/search";
import { PARAMS, sequencePlans } from "../../../packages/starchess-ml/src/sequence";
import { digest } from "./fit-value";
import { proxyParent } from "./human-proxy";
import { snapshotContext } from "./panel";
import { write } from "./population";
import { boundedEncoder, fitSequence, loadSequence, readSplit } from "./train-sequence";

export const LEARNED_PROPOSALS = Object.freeze({
  version: "starchess.learned-proposals.v1", width: 12, limit: 48, capacity: EXPANDED_PROPOSAL_COUNT,
});

export function learnedAdditions(weights: Float64Array): typeof expandedPlans {
  assert(weights.length === PARAMS && weights.every(Number.isFinite), "Invalid sequence parameters");
  const { width, limit, capacity } = LEARNED_PROPOSALS;
  return (snapshot, context, observationJson, shortlist) => {
    const observation = decodeObservation(observationJson);
    const { side, cells, own } = observation;
    assert(context.side === side && context.bank[side] === own.minerals, "Proposal recipient mismatch");
    const { snapshot: parent, bank } = proxyParent(observation);
    const lit = new Set(cells.filter(cell => cell.visibility === "lit").map(cell => cell.square));
    const visible = snapshot.mines?.filter(mine => mine.color !== side && lit.has(mine.at)) ?? [];
    parent.mines = [...parent.mines!, ...visible];
    const seen = new Set(shortlist.map(planKey));
    const preferred: Plan[] = [];
    for (const { plan } of sequencePlans(observationJson, weights, width, limit)) {
      if (shortlist.length + preferred.length >= capacity) break;
      const key = planKey(plan);
      if (seen.has(key) || !safeProxyPlan(plan) || !applyCandidate(parent, { actions: [...plan], score: 0 }, side)) continue;
      preferred.push(plan);
      seen.add(key);
    }
    const rest = expandedPlans(parent, { side, bank }, observationJson, [...shortlist, ...preferred]);
    return [...preferred, ...rest];
  };
}

type Split = Awaited<ReturnType<typeof readSplit>>;
type Sequence = Awaited<ReturnType<typeof loadSequence>>;

export function verifyProposalFit(split: Split, sequence: Sequence) {
  assert(sequence.split === "train" && sequence.source === split.source, "Expected training-only sequence for this export");
  const held = new Set(split.validation.map(row => row.trajectory));
  assert(split.training.every(row => !held.has(row.trajectory)), "Held-out trajectory in proposal training");
  const encode = boundedEncoder();
  const training = split.training.flatMap(row => row.decisions.flatMap(encode));
  const { weights } = fitSequence(training, []);
  assert(sequence.weights.length === weights.length && weights.every((value, i) => sequence.weights[i] === value),
    "Proposal weights disagree with training-only fit");
}

export async function verifyProposalTrial(history: string, trialPath: string) {
  const sequence = await loadSequence(trialPath);
  const split = await readSplit(history);
  verifyProposalFit(split, sequence);
  return { sequence, split };
}

function latency(times: number[]) {
  times.sort((a, b) => a - b);
  return { p50: times[Math.floor(times.length / 2)], p95: times[Math.floor(times.length * 0.95)], max: times.at(-1) };
}

export function compareProposals(split: Split, weights: Float64Array) {
  const decisions = split.validation.reduce((sum, game) => sum + game.decisions.length, 0);
  assert(decisions && decisions * 2 * EXPANDED_PROPOSAL_COUNT <= 850_000, "Invalid proposal audit size");
  const additions = learnedAdditions(weights);
  const known = new Set(split.training.flatMap(g => g.decisions.map(d => digest(d.observation))));
  const tally = () => ({ decisions: 0, expanded: 0, learned: 0, gained: 0, lost: 0 });
  const all = tally(), unseenObservations = tally();
  const times = { expanded: [] as number[], learned: [] as number[] };
  const rows = { expanded: 0, learned: 0 };
  for (const { game, decisions } of split.validation) {
    const side = game.playerColor;
    let step = 0;
    replayMatchHistoryGame(game, (session, plans) => {
      const decision = decisions[step++]!;
      const context = snapshotContext(session, side, () => 0.5);
      assert.equal(context.observationJson, decision.observation);
      const { parent, incumbent, proposalPool } = prepareSearch(session.snapshot, context, TUTORIAL_PLANNING_PROFILE);
      const shortlist = proposalPool(PROPOSAL_COUNT);
      function measure(arm: keyof typeof times) {
        const start = performance.now();
        const pool = new Map<string, Plan>();
        preparePolicy([parent, context, incumbent, () => shortlist], {
          expanded: true, additions: arm === "learned" ? additions : expandedPlans,
          onPool(candidates) {
            for (const row of candidates) pool.set(row.key, row.plan);
            assert(pool.size === candidates.length && pool.size <= EXPANDED_PROPOSAL_COUNT);
          },
        });
        times[arm].push(performance.now() - start);
        rows[arm] += pool.size;
        for (const plan of pool.values()) validatePlanAgainstParent(parent, side, session.bank, plan);
        return pool;
      }
      const first = all.decisions % 2 === 0;
      const a = measure(first ? "expanded" : "learned");
      const b = measure(first ? "learned" : "expanded");
      const key = planKey(decision.target);
      assert.equal(planKey(plans[side]), key);
      const original = (first ? a : b).has(key);
      const learned = (first ? b : a).has(key);
      const update = (counts: ReturnType<typeof tally>) => {
        counts.decisions++;
        counts.expanded += Number(original);
        counts.learned += Number(learned);
        counts.gained += Number(learned && !original);
        counts.lost += Number(original && !learned);
      };
      update(all);
      if (!known.has(digest(decision.observation))) update(unseenObservations);
    }, { onSpecialsUsedDifference() {} });
    assert.equal(step, decisions.length);
  }
  assert.equal(all.decisions, decisions);
  return { all, unseenObservations, rows, latencyMs: { expanded: latency(times.expanded), learned: latency(times.learned) } };
}

if (import.meta.main) {
  const [history, trial] = Bun.argv.slice(2);
  assert(history && trial && Bun.argv.length === 4, "Expected Review export and training-only trial.json");
  const { split, sequence } = await verifyProposalTrial(history, trial);
  const result = {
    source: split.source, sequence: sequence.id, settings: LEARNED_PROPOSALS,
    trainingGames: split.training.length, heldOutGames: split.validation.length, replay: split.replay,
    ...compareProposals(split, sequence.weights),
  };
  mkdirSync(".cache/ml", { recursive: true });
  const dir = mkdtempSync(".cache/ml/learned-proposals-");
  write(dir + "/summary.json", result);
  console.log(dir);
  console.log(JSON.stringify(result));
}
