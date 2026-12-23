// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml, _spec/ml-cc-tracking.puml
import { decodeObservation, encodeObservation } from "@chess-coach/contracts";
import { projectBeliefs, seedBeliefStates } from "@chess-coach/contracts/beliefs";
import { seedRecipient } from "@chess-coach/contracts/recipient";
import { seedCausalState } from "@chess-coach/starchess-core/causal-producer";
import type { AttackerMemory, CCIntel, KnownVsSeen, Rng, RunnerMemory } from "@chess-coach/starchess-core";
import type { ScFenSnapshot, StarChessColor } from "@chess-coach/starchess-core/engine";
import { recoverMlCc } from "./cc-tracking";

export type MlPlanningContext = {
  side: StarChessColor;
  bank: Readonly<Record<StarChessColor, number>>;
  kvs?: KnownVsSeen;
  ccIntel?: CCIntel | null;
  enemyCcLives?: number;
  runnerMemory?: RunnerMemory | null;
  attackerMemory?: AttackerMemory | null;
  rng?: Rng;
  observationJson?: string;
};

export function observeMlParent(snapshot: ScFenSnapshot, context: MlPlanningContext): string {
  const { side, bank, kvs, ccIntel, runnerMemory, attackerMemory } = context;
  const { state } = seedRecipient(snapshot, seedCausalState(snapshot), side, bank[side]);
  const beliefs = seedBeliefStates(snapshot);
  if (kvs) beliefs.kvs.perSide[side] = kvs;
  if (ccIntel) beliefs.ccIntel.perSide[side] = ccIntel;
  if (runnerMemory) beliefs.runner.perSide[side] = runnerMemory;
  if (attackerMemory) beliefs.attacker.perSide[side] = attackerMemory;
  return encodeObservation({ ...state.observation, beliefs: projectBeliefs(beliefs, side) });
}

export function policyContext(snapshot: ScFenSnapshot, ctx: MlPlanningContext) {
  const ccIntel = recoverMlCc(snapshot, ctx.side, ctx.ccIntel);
  if (!ctx.observationJson) {
    const projected = { ...ctx, ccIntel };
    return { ...projected, observationJson: observeMlParent(snapshot, projected) };
  }
  const observation = decodeObservation(ctx.observationJson);
  const { focus, strength, dist } = ccIntel;
  const beliefs = { ...observation.beliefs, cc: { focus, strength, dist } };
  return { ...ctx, ccIntel, observationJson: JSON.stringify({ ...observation, beliefs }) };
}
