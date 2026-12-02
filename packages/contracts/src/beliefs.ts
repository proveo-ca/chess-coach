// SPEC: _spec/observations.puml
import {
  seedAttackerMemory,
  seedCcIntelForOpening,
  seedKvsForOpening,
  seedRunnerMemory,
  updateAttackersForSnap,
  updateCcIntelForSnap,
  updateKvsForSnap,
  updateRunnersForSnap,
  witnessFromEndTurn,
  type AttackerMemoryState,
  type CcIntelState,
  type KvsState,
  type RunnerMemoryState,
} from "@chess-coach/starchess-core/strategic-folds";
import type {
  BeginScTurnResult,
  EndScTurnResult,
  ScFenSnapshot,
  ScPiece,
  Square,
  StarChessColor,
} from "@chess-coach/starchess-core/engine";

/**
 * The four cross-ply strategic belief states, owned by the game session and
 * folded once per transition — the same core folds every strategic host
 * threads. Teacher and learner consume projections of these same objects, so
 * observation/host parity holds by construction.
 */
export type BeliefStates = {
  kvs: KvsState;
  ccIntel: CcIntelState;
  runner: RunnerMemoryState;
  attacker: AttackerMemoryState;
};

/** Structural transition view (avoids a session type import cycle). */
export type BeliefTransition = {
  session: { snapshot: ScFenSnapshot };
  native:
    | { kind: "opened"; value: { result: BeginScTurnResult } }
    | { kind: "settled"; value: { result: EndScTurnResult } };
};

/** Seed exactly as the strategic script's host does at an opening snapshot. */
export const seedBeliefStates = (opening: ScFenSnapshot): BeliefStates => ({
  kvs: seedKvsForOpening(opening),
  ccIntel: seedCcIntelForOpening(),
  runner: seedRunnerMemory(),
  attacker: seedAttackerMemory(),
});

/**
 * The strategic fold, verbatim: a turn-open chip ply folds immediately with
 * its own witness; a settle folds at the advanced snapshot; an opened
 * transition without a chip ply folds nothing.
 */
export const foldBeliefStates = (states: BeliefStates, transition: BeliefTransition): void => {
  const snapshot = transition.session.snapshot;
  if (transition.native.kind === "opened") {
    const asResolve = transition.native.value.result.asResolve;
    if (!asResolve) return;
    states.kvs = updateKvsForSnap(states.kvs, snapshot);
    states.ccIntel = updateCcIntelForSnap(states.ccIntel, snapshot);
    const witness = witnessFromEndTurn(asResolve);
    states.runner = updateRunnersForSnap(states.runner, snapshot, witness);
    states.attacker = updateAttackersForSnap(states.attacker, snapshot, witness);
    return;
  }
  const result = transition.native.value.result;
  states.kvs = updateKvsForSnap(states.kvs, snapshot);
  states.ccIntel = updateCcIntelForSnap(states.ccIntel, snapshot);
  const witness = witnessFromEndTurn(result);
  states.runner = updateRunnersForSnap(states.runner, snapshot, witness);
  states.attacker = updateAttackersForSnap(states.attacker, snapshot, witness);
};

/** Zod-valid, sorted, per-side projection of one side's belief state. */
export const projectBeliefs = (
  states: BeliefStates,
  side: StarChessColor,
): {
  cc: { focus: Square; strength: number; dist: { square: Square; p: number }[] };
  runners: { seenAt: Square; seenTurn: number; possible: Square[]; confidence: number }[];
  attackers: { at: Square; piece: ScPiece["type"]; turn: number }[];
  kvs: { known: number; scouted: number; captured: number; gap: number };
} => {
  const cc = states.ccIntel.perSide[side];
  const kvs = states.kvs.perSide[side];
  const dist = [...cc.dist.entries()]
    .filter(([, p]) => p > 0)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([square, p]) => ({ square, p }));
  const runners = states.runner.perSide[side].ghosts
    .map((ghost) => ({
      seenAt: ghost.seenAt,
      seenTurn: ghost.seenTurn,
      possible: [...ghost.possible].sort(),
      confidence: ghost.confidence,
    }))
    .sort((a, b) => (a.seenAt < b.seenAt ? -1 : a.seenAt > b.seenAt ? 1 : 0));
  const attackers = states.attacker.perSide[side].attackers
    .map((attacker) => ({ at: attacker.at, piece: attacker.piece, turn: attacker.turn }))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.turn - b.turn));
  return {
    cc: { focus: cc.focus, strength: cc.strength, dist },
    runners,
    attackers,
    kvs: {
      known: kvs.known,
      scouted: kvs.scouted,
      captured: kvs.captured,
      gap: kvs.gap,
    },
  };
};
