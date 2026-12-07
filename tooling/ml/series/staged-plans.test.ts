// SPEC: _spec/ml-architecture-series.puml
import { expect, test } from "bun:test";
import { openGame } from "../../../packages/contracts/src/game-session";
import { validatePlanAgainstParent, type LadderSnapshotContext } from "../../../packages/runtime/src/ladder/drivers";
import { openingForSeed } from "../../../packages/runtime/src/ladder/openings";
import { familyKey, planKey } from "../../../packages/runtime/src/ladder/plan-key";
import { strategicShortlist } from "../../../packages/starchess-ml/src/search";
import { prepareStaged } from "./staged-plans";

test("staged nominations preserve the baseline and admit distinct B/C/F plans", () => {
  const { propose } = prepareStaged();
  const novelFamilies = new Set<string>();
  let novelPlans = 0;
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const { session } = openGame(openingForSeed(seed).session);
    for (const side of ["w", "b"] as const) {
      const ctx: LadderSnapshotContext = {
        side,
        storedFor: session.bank[side],
        bank: session.bank,
        kvs: session.beliefs.kvs.perSide[side],
        ccIntel: session.beliefs.ccIntel.perSide[side],
        runnerMemory: session.beliefs.runner.perSide[side],
        attackerMemory: session.beliefs.attacker.perSide[side],
        observationJson: JSON.stringify(session.recipients[side].observation),
        movetimeMs: 0,
        rng: () => 0.5,
      };
      const pool = strategicShortlist(session.snapshot, ctx, 24);
      const strategic = (limit: number) => pool.slice(0, limit);
      const incumbent = strategic(4);
      const nominees = propose(session.snapshot, ctx, incumbent, strategic);
      expect(nominees.slice(0, 2)).toEqual(incumbent.slice(0, 2));
      expect(nominees.length).toBeLessThanOrEqual(4);
      expect(new Set(nominees.map(planKey)).size).toBe(nominees.length);
      expect(propose(session.snapshot, ctx, incumbent, strategic)).toEqual(nominees);
      const enemy = side === "w" ? "b" : "w";
      const changed = structuredClone(session.snapshot);
      changed.ccLives[enemy] = 1;
      changed.gas[enemy] = 0;
      expect(propose(changed, { ...ctx, bank: { ...ctx.bank, [enemy]: 0 } }, incumbent, strategic)).toEqual(nominees);
      const incumbentKeys = new Set(incumbent.map(planKey));
      for (const plan of nominees) {
        validatePlanAgainstParent(session.snapshot, side, session.bank, plan);
        if (incumbentKeys.has(planKey(plan))) continue;
        const timings = plan.map(action => action.timing);
        expect(timings).toEqual([...timings].sort());
        expect(plan.length).toBeLessThanOrEqual(4);
        novelFamilies.add(familyKey(plan));
        novelPlans++;
      }
    }
  }
  expect(novelPlans).toBeGreaterThan(0);
  expect(novelFamilies.size).toBeGreaterThan(1);
}, 20_000);
