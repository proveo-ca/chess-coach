// SPEC: _spec/ladder-runtime.puml
import { createHash } from "node:crypto";
import { adjutant } from "@chess-coach/starchess-core";
import type { ScActionInput, ScFenSnapshot } from "@chess-coach/starchess-core/engine";
import { initializeGame, openGame, settleGame } from "../../../contracts/src/game-session";
import type { GameSession, GameTransition } from "../../../contracts/src/game-session";
import { drawStream } from "../rng";
import type { StarChessColor } from "@chess-coach/starchess-core/engine";
import { validatePlanAgainstParent } from "./drivers";
import { deriveLadderStream } from "./rng";

export const OPENING_VERSION = "chess-coach.ladder-opening-v1";
export const EXPERIMENT_OPENING_VERSION = "chess-coach.ladder-opening-experiment-v1";

export type LadderOpening = {
  session: GameSession;
  /** 0 for the canonical opening; otherwise 1..6 naive-vs-naive prologue windows. */
  prologueWindows: number;
  /** Prologue transitions, oldest first — fold strategic memories through them. */
  prologue: readonly GameTransition[];
};

const SIDES = ["w", "b"] as const;

const prologueWindowCount = (seedIndex: number): number =>
  1 +
  (createHash("sha256").update(JSON.stringify([OPENING_VERSION, seedIndex])).digest().readUInt32BE(0) %
    6);

/** One naive-vs-naive prologue plan for `side`, drawn from a dedicated opening stream. */
const naivePlan = (
  snapshot: ScFenSnapshot,
  side: StarChessColor,
  bank: Readonly<Record<StarChessColor, number>>,
  rng: () => number,
): readonly ScActionInput[] => {
  const result = adjutant(structuredClone(snapshot), {
    color: side,
    storedFor: (color) => bank[color],
    rng,
  });
  return (result.snapshot.queue?.actions ?? []).map(
    ({ seq: _seq, ...action }) => action,
  ) as ScActionInput[];
};

/**
 * Deterministic opening for a ladder seed.
 */
export function openingForSeed(seedIndex: number): LadderOpening {
  if (!Number.isSafeInteger(seedIndex) || seedIndex < 0) throw new Error("Ladder opening: SEED");
  if (seedIndex === 0) return { session: initializeGame(), prologueWindows: 0, prologue: [] };

  const canonicalFallback = (): LadderOpening => ({
    session: initializeGame(),
    prologueWindows: 0,
    prologue: [],
  });

  const windows = prologueWindowCount(seedIndex);
  let session = initializeGame();
  const prologue: GameTransition[] = [];
  const streams = {
    w: deriveLadderStream(String(seedIndex), "w", "opening"),
    b: deriveLadderStream(String(seedIndex), "b", "opening"),
  };

  for (let window = 0; window < windows; window += 1) {
    if (session.phase === "terminal") return canonicalFallback();
    const opened = openGame(session);
    if (opened.session.phase === "terminal") return canonicalFallback();

    const plans: { w: readonly ScActionInput[]; b: readonly ScActionInput[] } = { w: [], b: [] };
    for (const side of SIDES) {
      let stream = streams[side];
      const rng = (): number => {
        const draw = drawStream(stream);
        stream = draw.after;
        return draw.uniform;
      };
      const actions = naivePlan(opened.session.snapshot, side, opened.session.bank, rng);
      streams[side] = stream;
      plans[side] = validatePlanAgainstParent(
        opened.session.snapshot,
        side,
        opened.session.bank,
        actions,
      ).actions;
    }
    const settled = settleGame(opened.session, plans);
    prologue.push(settled);
    session = settled.session;
  }

  if (session.phase === "terminal") return canonicalFallback();
  return { session, prologueWindows: windows, prologue };
}
