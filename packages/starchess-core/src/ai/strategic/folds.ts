// SPEC: _spec/apps/starchess/core/adjutant/strategic/strategic-architecture.puml
/**
 * The four cross-ply strategic folds as a narrow, planner-free module: the
 * seeds, the per-snapshot updates, the settle-witness adapter and the memory
 * windows — everything the game session threads forward, and nothing of the
 * planner (no orchestrator, no strategies, no plans).
 *
 * The session layer imports this instead of the core root so its runtime
 * closure carries the belief kernels alone.
 */
export {
  seedKvsForOpening,
  updateKvsForSnap,
  seedCcIntelForOpening,
  updateCcIntelForSnap,
  seedRunnerMemory,
  updateRunnersForSnap,
  seedAttackerMemory,
  updateAttackersForSnap,
  witnessFromEndTurn,
  type AttackerMemoryState,
  type CcIntelState,
  type KvsState,
  type RunnerMemoryState,
} from "./tracking";
export { RUNNER_MEMORY_FLOOR } from "./runners";
export { ATTACKER_MEMORY_TURNS } from "./attackers";
