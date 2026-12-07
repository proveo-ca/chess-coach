// SPEC: _spec/ml-architecture-pilot.puml, _spec/ml-architecture-series.puml
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { CC_MAX_LIVES, type StarChessColor } from "../../packages/starchess-core/src/engine/index";
import { openGame, settleGame } from "../../packages/contracts/src/game-session";
import {
  validatePlanAgainstParent,
  type LadderSideDriver,
  type LadderSnapshotContext,
} from "../../packages/runtime/src/ladder/drivers";
import { gate } from "../../packages/runtime/src/ladder/gate";
import { openingForSeed } from "../../packages/runtime/src/ladder/openings";
import { planKey } from "../../packages/runtime/src/ladder/plan-key";
import { runSchedule } from "../../packages/runtime/src/ladder/runner";
import { schedule } from "../../packages/runtime/src/ladder/schedule";
import { strategicDriver, STRATEGIC_SCRIPT_ID } from "../../packages/runtime/src/ladder/strategic-script";

import { hypotheses, LIMITS, resolvePlans, select, type Plan } from "../../packages/starchess-ml/src/search";
export { replyScenarios, resolvePlans, scorePlan, select, shortlist, strategicOptions, strategicShortlist, value } from "../../packages/starchess-ml/src/search";
export type { Plan, SearchEvaluator, SearchHooks, SearchProposer } from "../../packages/starchess-ml/src/search";

type Side = StarChessColor;
export const SEARCH_SCRIPT_ID = "adjutant-strategic-search";
const PILOT_SEEDS = [40, 41, 42, 43, 44, 45, 46, 47];
const CONFIRMATION_SEEDS = Array.from({ length: 20 }, (_, index) => 48 + index);
const DISTINCT_START_SEED = 68;
const DISTINCT_OPENINGS = 20;
const MAX_DISTINCT_SEED = 512;
const SIDES: readonly Side[] = ["w", "b"];
const other = (side: Side): Side => side === "w" ? "b" : "w";

function verify(seeds: readonly number[]) {
  assert.equal(strategicDriver.kind, "snapshot");
  const base = strategicDriver;
  let openings = 0;
  for (const seed of seeds) {
    const { session } = openGame(openingForSeed(seed).session);
    const plans: Record<Side, Plan> = { w: [], b: [] };
    for (const side of SIDES) {
      const ctx: LadderSnapshotContext = {
        side,
        storedFor: session.bank[side],
        bank: session.bank,
        kvs: session.beliefs.kvs.perSide[side],
        ccIntel: session.beliefs.ccIntel.perSide[side],
        runnerMemory: session.beliefs.runner.perSide[side],
        attackerMemory: session.beliefs.attacker.perSide[side],
        movetimeMs: 0,
        rng: () => 0.5,
      };
      const check = select(session.snapshot, ctx);
      const expected = base.plan(session.snapshot, ctx);
      assert(!(expected instanceof Promise));
      assert.equal(planKey(check.baseline), planKey(expected.actions));
      assert.deepEqual(select(session.snapshot, ctx), check);
      plans[side] = validatePlanAgainstParent(session.snapshot, side, session.bank, check.selected).actions;
      const fogProjection = hypotheses(session.snapshot, ctx);
      const changed = structuredClone(session.snapshot);
      const foe = other(side);
      changed.ccLives[foe] = 1;
      changed.gas[foe] = 0;
      changed.stored![foe] = 0;
      assert.deepEqual(hypotheses(changed, { ...ctx, bank: { ...ctx.bank, [foe]: 0 } }), fogProjection);
      openings++;
    }
    const actual = settleGame(session, plans).session;
    const simulation = resolvePlans(session.snapshot, session.bank, plans);
    assert(simulation);
    assert.deepEqual(simulation.bank, actual.bank);
    assert.deepEqual({ ...simulation.settled, stored: simulation.bank }, actual.snapshot);
  }
  return {
    baselineIdentityAndLegality: openings,
    deterministicSelections: openings,
    hiddenResourceInvariance: openings,
    authoritativeSettlementParity: seeds.length,
  };
}

function latency(values: readonly number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    calls: sorted.length,
    meanMs: sorted.reduce((a, b) => a + b, 0) / Math.max(1, sorted.length),
    p95Ms: sorted[Math.max(0, Math.ceil(0.95 * sorted.length) - 1)] ?? 0,
    maxMs: sorted.at(-1) ?? 0,
  };
}

function openingIdentity(seedIndex: number): string {
  const { snapshot, bank } = openingForSeed(seedIndex).session;
  return createHash("sha256").update(JSON.stringify([snapshot, bank])).digest("hex");
}

function distinctOpeningSeeds(): number[] {
  const seen = new Set([...PILOT_SEEDS, ...CONFIRMATION_SEEDS].map(openingIdentity));
  const seeds: number[] = [];
  for (let seed = DISTINCT_START_SEED; seed <= MAX_DISTINCT_SEED && seeds.length < DISTINCT_OPENINGS; seed++) {
    const identity = openingIdentity(seed);
    if (seen.has(identity)) continue;
    seen.add(identity);
    seeds.push(seed);
  }
  assert(seeds.length > 0);
  return seeds;
}

async function main(mode: "" | "--confirmation" | "--distinct-openings") {
  const seeds = mode === "--distinct-openings" ? distinctOpeningSeeds()
    : mode === "--confirmation" ? CONFIRMATION_SEEDS : PILOT_SEEDS;
  const openingIds = seeds.map(openingIdentity);
  assert.equal(strategicDriver.kind, "snapshot");
  const base = strategicDriver;
  const checks = verify(seeds);
  const baselineMs: number[] = [];
  const searchMs: number[] = [];
  let changedPlans = 0;
  let comparedWindows = 0;
  let comparisons = 0;
  const baseline: LadderSideDriver = {
    ...base,
    async plan(snapshot, context) {
      const started = performance.now();
      const result = await base.plan(snapshot, context);
      baselineMs.push(performance.now() - started);
      return result;
    },
  };
  const search: LadderSideDriver = {
    kind: "snapshot",
    scriptId: SEARCH_SCRIPT_ID,
    plan(snapshot, ctx) {
      const started = performance.now();
      const result = select(snapshot, ctx);
      searchMs.push(performance.now() - started);
      if (result.comparisons > 0) comparedWindows++;
      comparisons += result.comparisons;
      if (planKey(result.selected) !== planKey(result.baseline)) changedPlans++;
      return { actions: result.selected };
    },
  };
  const ladder = schedule([STRATEGIC_SCRIPT_ID, SEARCH_SCRIPT_ID], {
    games: seeds.length,
    seeds: seeds.map((seedIndex) => ({ seedIndex, split: "heldOut" })),
  });
  const gateConfig = { baseline: STRATEGIC_SCRIPT_ID, candidate: SEARCH_SCRIPT_ID, kind: "superior", marginElo: 0 } as const;
  const started = performance.now();
  const records = await runSchedule(ladder, {
    scripts: { [STRATEGIC_SCRIPT_ID]: baseline, [SEARCH_SCRIPT_ID]: search },
  });
  const outcomeCounts = { wins: 0, draws: 0, losses: 0, aborted: 0 };
  const representativeSeeds = new Map<string, number>();
  for (const [index, identity] of openingIds.entries()) {
    if (!representativeSeeds.has(identity)) representativeSeeds.set(identity, seeds[index]!);
  }
  const distinctSeeds = new Set(representativeSeeds.values());
  const games = records.map((record) => {
    const searchColor = record.a === SEARCH_SCRIPT_ID ? record.colourOfA : other(record.colourOfA);
    const result = record.status === "aborted" ? "aborted" : record.outcome?.draw ? "draws"
      : record.outcome?.winner === searchColor ? "wins" : "losses";
    outcomeCounts[result]++;
    return {
      seedIndex: record.seedIndex,
      searchColor,
      result,
      turns: record.turns,
      abort: record.abort,
      historyTailDigest: record.integrity.historyTailDigest,
    };
  });
  const result = {
    version: "chess-coach.ml-architecture-pilot.search.v1",
    run: ["bun _work/ml-architecture-pilot/search.ts", mode].filter(Boolean).join(" "),
    seeds,
    distinctOpenings: new Set(openingIds).size,
    openingIds,
    ...(mode === "--distinct-openings" ? { distinctSelection: {
      firstSeed: DISTINCT_START_SEED,
      lastAllowedSeed: MAX_DISTINCT_SEED,
      targetOpenings: DISTINCT_OPENINGS,
      excludedSeeds: [...PILOT_SEEDS, ...CONFIRMATION_SEEDS],
      openingIdentity: "sha256(JSON.stringify([session.snapshot, session.bank]))",
    } } : {}),
    limits: LIMITS,
    assumptions: {
      proposalProvider: "shipped Strategic shortlist uses its normal snapshot context",
      projection: "visible enemy units, own units/mines/tank modes, Command Center posterior, runner ghosts",
      enemyCCLives: CC_MAX_LIVES,
      enemyGas: "acting side's planning capacity",
      enemyTankMode: "mobile",
      enemyMines: "omitted",
      replies: "Strategic ranked proposals on projected parent",
      aggregation: "uniform replies and normalized Command Center posterior",
      horizon: "one simultaneous settlement plus forced next-opening checks",
      settlement: "engine appender and resolver on projected parent; wire admission and journaling occur in rated games",
      tie: "Strategic order",
    },
    checks,
    outcomeCounts,
    gate: gate(records, gateConfig),
    ...(distinctSeeds.size !== seeds.length ? {
      openingDeduplicationSensitivity: {
        rule: "Keep first seed per opening snapshot+bank identity within cohort",
        seeds: [...distinctSeeds],
        gate: gate(records.filter((record) => distinctSeeds.has(record.seedIndex)), gateConfig),
      },
    } : {}),
    timing: { baseline: latency(baselineMs), search: latency(searchMs), wallMs: performance.now() - started },
    searchActivity: { changedPlans, comparedWindows, comparisons },
    games,
  };
  const suffix = mode ? mode.slice(1) : "";
  const output = fileURLToPath(new URL(`./search${suffix}.json`, import.meta.url));
  await Bun.write(output, JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify({ outcomeCounts, gate: result.gate, timing: result.timing, searchActivity: result.searchActivity }, null, 2));
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  const mode = args[0] ?? "";
  assert(args.length <= 1 && (mode === "" || mode === "--confirmation" || mode === "--distinct-openings"));
  await main(mode);
}
