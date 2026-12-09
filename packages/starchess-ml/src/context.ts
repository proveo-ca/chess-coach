// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml
import { encodeObservation } from "@chess-coach/contracts";
import { projectBeliefs, seedBeliefStates } from "@chess-coach/contracts/beliefs";
import { seedRecipient } from "@chess-coach/contracts/recipient";
import { seedCausalState } from "@chess-coach/starchess-core/causal-producer";
import type { AttackerMemory, CCIntel, KnownVsSeen, Rng, RunnerMemory } from "@chess-coach/starchess-core";
import type { ScFenSnapshot, StarChessColor } from "@chess-coach/starchess-core/engine";

export type MlPlanningContext = {
  side: StarChessColor;
  bank: Readonly<Record<StarChessColor, number>>;
  kvs?: KnownVsSeen;
  ccIntel?: CCIntel | null;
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
