// SPEC: _spec/ml-architecture-series.puml, _spec/ml-three-way-ladder.puml, _spec/ml-stockfish-gate.puml, _spec/ml-tutorial-curriculum.puml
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
import { strategicShortlist } from "../../../packages/starchess-ml/src/search";

export type PanelOpening = { seedIndex: number; identity: string; opening: LadderOpening };
type Trial = "anchor" | "split" | "staged" | "value" | "distilled";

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
export const VALUE_CURVE_OPENING_SETTINGS = Object.freeze({
  firstExtensionSeed: 3000,
  lastExtensionSeed: 4095,
  previousTrainingCount: 12,
  trainingCount: 144,
  pairedCount: 32,
});
export const THREE_WAY_OPENING_SETTINGS = Object.freeze({
  firstSeed: 4200,
  lastSeed: 4711,
  pairedCount: 40,
});
export const STOCKFISH_GATE_OPENING_SETTINGS = Object.freeze({
  firstSeed: 5200,
  lastSeed: 5711,
  warmupCount: 2,
  pairedCount: 24,
});
const STOCKFISH_GATE_PANELS = [
  STOCKFISH_GATE_OPENING_SETTINGS,
  Object.freeze({ ...STOCKFISH_GATE_OPENING_SETTINGS, firstSeed: 5720, lastSeed: 6231 }),
  Object.freeze({ ...STOCKFISH_GATE_OPENING_SETTINGS, firstSeed: 6240, lastSeed: 6751 }),
  Object.freeze({ ...STOCKFISH_GATE_OPENING_SETTINGS, firstSeed: 6760, lastSeed: 7271 }),
] as const;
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

function selectOpenings(firstSeed: number, lastSeed: number, required: number, seen: Set<string>) {
  const selected: PanelOpening[] = [];
  const skipped = { admissionOrTerminal: 0, duplicate: 0 };
  for (let seedIndex = firstSeed; seedIndex <= lastSeed && selected.length < required; seedIndex += 1) {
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
  return { selected, skipped };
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
  const { selected, skipped } = selectOpenings(
    PANEL_SETTINGS.firstSeed,
    PANEL_SETTINGS.lastSeed,
    PANEL_SETTINGS.trainingCount + PANEL_SETTINGS.pairedCount * trials.length,
    seen,
  );
  const train = selected.slice(0, PANEL_SETTINGS.trainingCount);
  const heldOut: Record<Trial, readonly PanelOpening[]> = {
    anchor: [], split: [], staged: [], value: [], distilled: [],
  };
  for (const [index, trial] of trials.entries()) {
    const start = PANEL_SETTINGS.trainingCount + PANEL_SETTINGS.pairedCount * index;
    heldOut[trial] = selected.slice(start, start + PANEL_SETTINGS.pairedCount);
  }
  return { train, heldOut, skipped, identities: seen };
}

let panel: ReturnType<typeof buildPanel> | undefined;

export function trainingOpenings(): readonly PanelOpening[] {
  return (panel ??= buildPanel()).train;
}

function buildValueCurvePanel() {
  const original = panel ??= buildPanel();
  const settings = VALUE_CURVE_OPENING_SETTINGS;
  const extraTrainingCount = settings.trainingCount - settings.previousTrainingCount;
  const { selected, skipped } = selectOpenings(
    settings.firstExtensionSeed,
    settings.lastExtensionSeed,
    extraTrainingCount + settings.pairedCount,
    new Set(original.identities),
  );
  return {
    training: Object.freeze([...original.train.slice(0, settings.previousTrainingCount), ...selected.slice(0, extraTrainingCount)]),
    heldOut: Object.freeze(selected.slice(extraTrainingCount)),
    skipped,
  };
}

let valueCurve: ReturnType<typeof buildValueCurvePanel> | undefined;

export function valueCurveOpenings() {
  return valueCurve ??= buildValueCurvePanel();
}

function seriesAndCurveIdentities(): Set<string> {
  const earlier = panel ??= buildPanel();
  const curve = valueCurveOpenings();
  return new Set([
    ...earlier.identities,
    ...curve.training.map(({ identity }) => identity),
    ...curve.heldOut.map(({ identity }) => identity),
  ]);
}

export function threeWayOpenings() {
  const seen = seriesAndCurveIdentities();
  const priorIdentityCount = seen.size;
  const { firstSeed, lastSeed, pairedCount } = THREE_WAY_OPENING_SETTINGS;
  const { selected, skipped } = selectOpenings(firstSeed, lastSeed, pairedCount, seen);
  return { openings: Object.freeze(selected), priorIdentityCount, skipped };
}

export function stockfishGateOpenings(panelIndex: 0 | 1 | 2 | 3 = 0) {
  const seen = seriesAndCurveIdentities();
  for (const { identity } of threeWayOpenings().openings) seen.add(identity);
  for (const previous of STOCKFISH_GATE_PANELS.slice(0, panelIndex)) {
    selectOpenings(previous.firstSeed, previous.lastSeed, previous.warmupCount + previous.pairedCount, seen);
  }
  const priorIdentityCount = seen.size;
  const settings = STOCKFISH_GATE_PANELS[panelIndex];
  const { firstSeed, lastSeed, warmupCount, pairedCount } = settings;
  const { selected, skipped } = selectOpenings(firstSeed, lastSeed, warmupCount + pairedCount, seen);
  return {
    settings,
    warmup: Object.freeze(selected.slice(0, warmupCount)),
    heldOut: Object.freeze(selected.slice(warmupCount)),
    priorIdentityCount,
    skipped,
  };
}

export const TUTORIAL_OPENING_PANELS = {
  practice: { firstSeed: 9800, lastSeed: 9999, capacity: 12 },
  ablation: { firstSeed: 10000, lastSeed: 10999, capacity: 64 },
  pilot: { firstSeed: 11000, lastSeed: 11999, capacity: 64 },
  final: { firstSeed: 12000, lastSeed: 20000, capacity: 2000 },
} as const;

export const PROMOTION_OPENING_PANELS = {
  practice: { firstSeed: 21000, lastSeed: 21199, capacity: 12 },
  ablation: { firstSeed: 21200, lastSeed: 22199, capacity: 64 },
  pilot: { firstSeed: 22200, lastSeed: 23199, capacity: 64 },
  final: { firstSeed: 23200, lastSeed: 31200, capacity: 2000 },
} as const;

export type TutorialPanelPhase = keyof typeof TUTORIAL_OPENING_PANELS;
type TutorialOpeningPanels = typeof TUTORIAL_OPENING_PANELS | typeof PROMOTION_OPENING_PANELS;

export function tutorialOpenings(
  phase: TutorialPanelPhase,
  pairs: number,
  earlierFinal: readonly Pick<PanelOpening, "seedIndex" | "identity">[] = [],
  panels: TutorialOpeningPanels = TUTORIAL_OPENING_PANELS,
) {
  const base = panels[phase];
  assert(Number.isSafeInteger(pairs) && pairs > 0 && pairs <= base.capacity, "Invalid tutorial opening count");
  const seen = seriesAndCurveIdentities();
  for (const { identity: key } of threeWayOpenings().openings) seen.add(key);
  for (const { firstSeed, lastSeed, pairedCount, warmupCount } of STOCKFISH_GATE_PANELS) {
    selectOpenings(firstSeed, lastSeed, warmupCount + pairedCount, seen);
  }
  const predecessors = panels === PROMOTION_OPENING_PANELS
    ? [...Object.values(TUTORIAL_OPENING_PANELS).slice(0, -1), ...Object.values(panels)]
    : Object.values(panels);
  for (const earlier of predecessors) {
    if (earlier === base) break;
    selectOpenings(earlier.firstSeed, earlier.lastSeed, earlier.capacity, seen);
  }
  for (const { identity: key } of earlierFinal) seen.add(key);
  const priorIdentityCount = seen.size;
  const settings = {
    ...base,
    firstSeed: Math.max(base.firstSeed, ...earlierFinal.map(({ seedIndex }) => seedIndex + 1)),
  };
  const { selected, skipped } = selectOpenings(settings.firstSeed, settings.lastSeed, pairs, seen);
  return { settings, priorIdentityCount, skipped, openings: selected };
}

export function tryTutorialOpeningForSeed(seedIndex: number): PanelOpening | null {
  const opening = diversifiedOpening(seedIndex);
  return opening && { seedIndex, identity: identity(opening), opening };
}

export function tutorialOpeningForSeed(seedIndex: number): PanelOpening {
  const opening = tryTutorialOpeningForSeed(seedIndex);
  assert(opening, `Cannot reconstruct tutorial opening ${seedIndex}`);
  return opening;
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
