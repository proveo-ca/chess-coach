// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml, _spec/packages/starchess-arena/arena.puml
import {
  applyCandidate,
  refillTurnGas,
  strategicAdjutant,
  UNIT_COST,
  type ScActionInput,
  type ScFenSnapshot,
} from "@chess-coach/starchess-core";
import { loadFrozenModel, planMl, TUTORIAL_PLANNING_PROFILE, type FrozenMlModel } from "@chess-coach/starchess-ml";

import type { ScriptPlan, ScriptPlayer, SideContext } from "./types";

export const ML_SCRIPT_NAME = "adjutant-ml";

function commitPlan(
  snapshot: ScFenSnapshot,
  { color, storedFor }: SideContext,
  actions: readonly ScActionInput[],
): ScriptPlan | null {
  if (actions.length === 0) return { snapshot };
  let spendMinerals = 0;
  for (const action of actions) {
    if (action.color !== color) return null;
    if (action.kind === "deploy") {
      if (!action.unit) return null;
      spendMinerals += UNIT_COST[action.unit];
    }
  }
  if (!Number.isSafeInteger(spendMinerals) || spendMinerals > storedFor) return null;
  const result = applyCandidate(snapshot, { score: 0, actions: [...actions], spendMinerals }, color);
  return result && { snapshot: result.snapshot, spendMinerals: result.spendMinerals?.amount };
}

export const mlScript = (options: { model?: FrozenMlModel | null } = {}): ScriptPlayer => {
  let model = options.model;
  return {
    name: ML_SCRIPT_NAME,
    recipientObservation: true,
    play(snapshot, context) {
      const { color, kvs, ccIntel, runnerMemory, attackerMemory, rng, observationJson } = context;
      if (snapshot.phase !== "P" || snapshot.queue?.actions.some((action) => action.color === color)) return { snapshot };
      const parent = context.planningParent?.snapshot ?? (
        snapshot.queue?.actions.length
          ? refillTurnGas({ ...snapshot, queue: { actions: [] } })
          : snapshot
      );
      const bank = context.planningParent?.bank ?? context.bank;
      if (model === undefined) {
        try {
          model = loadFrozenModel();
        } catch {
          model = null;
        }
      }
      if (model) {
        let planned: ScriptPlan | null;
        try {
          const actions = planMl(parent, { side: color, bank, kvs, ccIntel, runnerMemory, attackerMemory, rng, observationJson, ...context.mlCc },
            model, TUTORIAL_PLANNING_PROFILE);
          planned = commitPlan(snapshot, context, actions);
        } catch {
          planned = null;
        }
        if (planned) return planned;
      }
      const strategic = strategicAdjutant(parent, {
        color, storedFor: (side) => bank[side], kvs, ccIntel, runnerMemory, attackerMemory, rng,
        lastCCProbe: context.lastCCProbe,
      });
      const actions = (strategic.snapshot.queue?.actions ?? []).map(({ seq: _seq, ...action }) => action);
      return commitPlan(snapshot, context, actions) ?? { snapshot };
    },
  };
};
