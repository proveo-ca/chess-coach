// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml, _spec/observations.puml, _spec/ml-cc-tracking.puml
import {
  foldBeliefStates,
  projectBeliefs,
  seedBeliefStates,
  type BeliefStates,
} from "@chess-coach/contracts/beliefs";
import { produceRecipient, seedRecipient, type RecipientState } from "@chess-coach/contracts/recipient";
import { formatScFen } from "@chess-coach/starchess-core";
import type { ScAction, ScFenSnapshot, StarChessColor } from "@chess-coach/starchess-core/engine";
import { refillTurnGas } from "@chess-coach/starchess-core/engine";
import { beginWithJournal, endWithJournal, seedCausalState, type CausalState } from "@chess-coach/starchess-core/causal-producer";
import { advanceMlCc, seedMlCc, type MlCcState } from "./cc-tracking";

type Bank = Readonly<Record<StarChessColor, number>>;
type HistoryPly = { readonly actions: readonly ScAction[]; readonly next: ScFenSnapshot };
export type MlObservationHistory = { readonly opening: ScFenSnapshot; readonly turns: readonly HistoryPly[] };

type HistoryState = {
  key: string;
  side: StarChessColor;
  cursor: number;
  prefix: string[];
  opened: boolean;
  snapshot: ScFenSnapshot;
  native: CausalState;
  recipient: RecipientState;
  beliefs: BeliefStates;
  cc: MlCcState;
};

const queueFree = (snapshot: ScFenSnapshot): boolean => (snapshot.queue?.actions.length ?? 0) === 0;

const assertSameSnapshot = (recorded: ScFenSnapshot, resolved: ScFenSnapshot): void => {
  if (formatScFen(recorded) !== formatScFen({ ...resolved, stored: recorded.stored })) {
    throw new Error("ML observation history does not match the engine result");
  }
};

function seedHistory(opening: ScFenSnapshot, side: StarChessColor, key: string): HistoryState {
  if (opening.phase !== "P" || !opening.stored || !queueFree(opening)) {
    throw new Error("ML observation history needs an unopened snapshot and bank");
  }
  const native = seedCausalState(opening);
  const recipient = seedRecipient(opening, native, side, opening.stored[side]).state;
  return { key, side, cursor: 0, prefix: [], opened: false, snapshot: opening, native, recipient,
    beliefs: seedBeliefStates(opening), cc: seedMlCc(opening, side) };
}

function openTurn(state: HistoryState, chip: HistoryPly | undefined): void {
  const { side, snapshot, beliefs } = state;
  const opened = beginWithJournal(snapshot, state.native);
  const next = { ...opened.result.next, stored: snapshot.stored };
  if (opened.result.asResolve) {
    if (!chip || chip.actions.length !== 0) throw new Error("Missing ML turn-open history");
    assertSameSnapshot(chip.next, next);
    state.cc = advanceMlCc(state.cc, side, opened.result.asResolve, "opened");
    state.cursor++;
  }
  foldBeliefStates(beliefs, { session: { snapshot: next }, native: { kind: "opened", value: opened } });
  state.recipient = produceRecipient(state.recipient, next, opened.state, opened.journal,
    "opened", next.stored![side], [], projectBeliefs(beliefs, side)).state;
  state.snapshot = next;
  state.native = opened.state;
  state.opened = true;
}

function settleTurn(state: HistoryState, ply: HistoryPly): void {
  const { side, snapshot, beliefs } = state;
  if (!ply.next.stored) throw new Error("Missing ML settled bank");
  const queued = refillTurnGas({ ...snapshot, queue: { actions: [...ply.actions] } });
  const settled = endWithJournal(queued, state.native, { skipTurnStartChecks: true });
  assertSameSnapshot(ply.next, settled.result.next);
  state.cc = advanceMlCc(state.cc, side, settled.result, "settled");
  foldBeliefStates(beliefs, { session: { snapshot: ply.next }, native: { kind: "settled", value: settled } });
  state.recipient = produceRecipient(state.recipient, ply.next, settled.state, settled.journal,
    "settled", ply.next.stored[side], ply.actions, projectBeliefs(beliefs, side)).state;
  state.snapshot = ply.next;
  state.native = settled.state;
  state.opened = false;
  state.cursor++;
}

export function createObservationHistory() {
  let state: HistoryState | undefined;
  return {
    observe(snapshot: ScFenSnapshot, side: StarChessColor, bank: Bank, history: MlObservationHistory) {
      try {
        const key = formatScFen(history.opening);
        const prefix = history.turns.map(ply => JSON.stringify(ply));
        if (!state || state.key !== key || state.side !== side || state.prefix.some((ply, i) => prefix[i] !== ply)) {
          state = seedHistory(history.opening, side, key);
        }
        while (state.cursor < history.turns.length) {
          if (!state.opened) openTurn(state, history.turns[state.cursor]);
          const turn = history.turns[state.cursor];
          if (turn) settleTurn(state, turn);
        }
        if (!state.opened) openTurn(state, undefined);
        if (state.snapshot.stored?.w !== bank.w || state.snapshot.stored?.b !== bank.b || !queueFree(snapshot)) {
          throw new Error("ML planning parent does not match its history");
        }
        assertSameSnapshot(snapshot, state.snapshot);
        state.prefix = prefix;
        return {
          observationJson: JSON.stringify(state.recipient.observation),
          kvs: state.beliefs.kvs.perSide[side],
          ...state.cc,
          runnerMemory: state.beliefs.runner.perSide[side],
          attackerMemory: state.beliefs.attacker.perSide[side],
        };
      } catch {
        state = undefined;
        return undefined;
      }
    },
  };
}
