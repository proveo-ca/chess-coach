// SPEC: _spec/ladder-runtime.puml
import { adjutant, strategicAdjutant } from "@chess-coach/starchess-core";
import type { ScActionInput, ScFenSnapshot } from "@chess-coach/starchess-core/engine";
import type { LadderSideDriver } from "./drivers";

export const NAIVE_SCRIPT_ID = "adjutant-naive";
export const STRATEGIC_SCRIPT_ID = "adjutant-strategic";

/** Extract the committed plan from an adjutant result. */
const actionsOf = (snapshot: ScFenSnapshot): readonly ScActionInput[] =>
  (snapshot.queue?.actions ?? []).map(({ seq: _seq, ...action }) => action) as ScActionInput[];

/**
 * The shipped naive adjutant as a stateless snapshot driver.
 */
export const naiveDriver: LadderSideDriver = {
  kind: "snapshot",
  scriptId: NAIVE_SCRIPT_ID,
  plan(snapshot, ctx) {
    const result = adjutant(structuredClone(snapshot), {
      color: ctx.side,
      storedFor: (color) => ctx.bank[color],
      rng: ctx.rng,
    });
    return { actions: actionsOf(result.snapshot) };
  },
};

/**
 * The shipped strategic adjutant as a stateless snapshot driver.
 */
export const strategicDriver: LadderSideDriver = {
  kind: "snapshot",
  scriptId: STRATEGIC_SCRIPT_ID,
  plan(snapshot, ctx) {
    const result = strategicAdjutant(structuredClone(snapshot), {
      color: ctx.side,
      storedFor: (color) => ctx.bank[color],
      kvs: ctx.kvs,
      ccIntel: ctx.ccIntel,
      runnerMemory: ctx.runnerMemory,
      attackerMemory: ctx.attackerMemory,
      rng: ctx.rng,
    });
    return { actions: actionsOf(result.snapshot) };
  },
};
