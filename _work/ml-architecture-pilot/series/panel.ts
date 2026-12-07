// SPEC: _spec/ml-architecture-series.puml
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import {
  GameAdmissionError,
  initializeGame,
  openGame,
  settleGame,
  type GameSession,
  type GameTransition,
} from "../../../packages/contracts/src/game-session";
import type {
  ScActionInput,
  StarChessColor,
} from "../../../packages/starchess-core/src/engine/index";
import {
  LadderPlanRejection,
  validatePlanAgainstParent,
  type LadderSnapshotContext,
} from "../../../packages/runtime/src/ladder/drivers";
import {
  EXPERIMENT_OPENING_VERSION,
  openingForSeed,
  type LadderOpening,
} from "../../../packages/runtime/src/ladder/openings";
import { strategicShortlist } from "../search";

export type PanelOpening = { seedIndex: number; identity: string; opening: LadderOpening };
export type Trial = "anchor" | "split" | "staged" | "value" | "distilled";

export const PANEL_SETTINGS = {
  version: EXPERIMENT_OPENING_VERSION,
  firstSeed: 2000,
  lastSeed: 2511,
  trainingCount: 18,
  pairedCount: 24,
  proposalCount: 12,
  minPrologue: 2,
  maxPrologue: 6,
};
const trials = ["anchor", "split", "staged", "value", "distilled"] as const;
const sides = ["w", "b"] as const;

export function snapshotContext(
  session: GameSession,
  side: StarChessColor,
  rng: () => number,
): LadderSnapshotContext {
  return {
    side,
    bank: session.bank,
    storedFor: session.bank[side],
    kvs: session.beliefs.kvs.perSide[side],
    ccIntel: session.beliefs.ccIntel.perSide[side],
    runnerMemory: session.beliefs.runner.perSide[side],
    attackerMemory: session.beliefs.attacker.perSide[side],
    movetimeMs: 0,
    rng,
    observationJson: JSON.stringify(session.recipients[side].observation),
  };
}

function identity(opening: LadderOpening): string {
  return createHash("sha256")
    .update(JSON.stringify([opening.session.snapshot, opening.session.bank]))
    .digest("hex");
}

function seededStream(seedIndex: number): () => number {
  let state = createHash("sha256")
    .update(JSON.stringify([PANEL_SETTINGS.version, seedIndex])).digest().readUInt32BE(0);
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) + 0.5) / 0x1_0000_0000;
  };
}

function diversifiedOpening(seedIndex: number): LadderOpening | null {
  const rng = seededStream(seedIndex);
  const span = PANEL_SETTINGS.maxPrologue - PANEL_SETTINGS.minPrologue + 1;
  const prologueWindows = PANEL_SETTINGS.minPrologue + Math.floor(span * rng());
  const prologue: GameTransition[] = [];
  let session = initializeGame();
  try {
    for (let step = 0; step < prologueWindows; step += 1) {
      const parent = openGame(session).session;
      if (parent.phase === "terminal") return null;
      const plans: Record<StarChessColor, readonly ScActionInput[]> = { w: [], b: [] };
      for (const side of sides) {
        const options = strategicShortlist(
          parent.snapshot,
          snapshotContext(parent, side, rng),
          PANEL_SETTINGS.proposalCount,
        );
        const selected = options[Math.floor(options.length * rng())] ?? [];
        plans[side] = validatePlanAgainstParent(parent.snapshot, side, parent.bank, selected).actions;
      }
      const settled = settleGame(parent, plans);
      prologue.push(settled);
      session = settled.session;
      if (session.phase === "terminal") return null;
    }
    return { session, prologueWindows, prologue };
  } catch (error) {
    if (error instanceof LadderPlanRejection || error instanceof GameAdmissionError) return null;
    throw error;
  }
}

function buildPanel() {
  const legacySeeds = [
    ...Array.from({ length: 20 }, (_, offset) => offset),
    ...Array.from({ length: 28 }, (_, offset) => 40 + offset),
    68, 71, 72, 76, 85, 99, 124,
    ...Array.from({ length: 12 }, (_, offset) => 500 + offset),
    ...Array.from({ length: 20 }, (_, offset) => 600 + offset),
  ];
  const seen = new Set(legacySeeds.map((seedIndex) => identity(openingForSeed(seedIndex))));
  const selected: PanelOpening[] = [];
  const required = PANEL_SETTINGS.trainingCount + PANEL_SETTINGS.pairedCount * trials.length;
  const skipped = { admissionOrTerminal: 0, duplicate: 0 };
  for (let seedIndex = PANEL_SETTINGS.firstSeed;
    seedIndex <= PANEL_SETTINGS.lastSeed && selected.length < required;
    seedIndex += 1) {
    const opening = diversifiedOpening(seedIndex);
    if (!opening) {
      skipped.admissionOrTerminal += 1;
      continue;
    }
    const key = identity(opening);
    if (seen.has(key)) {
      skipped.duplicate += 1;
      continue;
    }
    seen.add(key);
    selected.push({ seedIndex, identity: key, opening });
  }
  assert.equal(selected.length, required, "Opening panel cannot fill every split");
  const train = selected.slice(0, PANEL_SETTINGS.trainingCount);
  const heldOut: Record<Trial, readonly PanelOpening[]> = {
    anchor: [], split: [], staged: [], value: [], distilled: [],
  };
  for (const [index, trial] of trials.entries()) {
    const start = PANEL_SETTINGS.trainingCount + PANEL_SETTINGS.pairedCount * index;
    heldOut[trial] = selected.slice(start, start + PANEL_SETTINGS.pairedCount);
  }
  return { train, heldOut, skipped };
}

let panel: ReturnType<typeof buildPanel> | undefined;

export function trainingOpenings(): readonly PanelOpening[] {
  return (panel ??= buildPanel()).train;
}

export function evaluationOpenings(trial: Trial): readonly PanelOpening[] {
  return (panel ??= buildPanel()).heldOut[trial];
}

export function openingManifest() {
  const { train, heldOut, skipped } = panel ??= buildPanel();
  const describe = ({ seedIndex, identity, opening }: PanelOpening) => ({
    seedIndex,
    identity,
    prologueWindows: opening.prologueWindows,
    historyTailDigest: opening.session.history.at(-1),
  });
  return {
    settings: PANEL_SETTINGS,
    skipped,
    training: train.map(describe),
    heldOut: Object.fromEntries(trials.map((trial) => [trial, heldOut[trial].map(describe)])),
  };
}
