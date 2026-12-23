// SPEC: _spec/observations.puml, _spec/recipient-production.puml
import { expect, test } from "bun:test";
import { knownForTurn } from "@chess-coach/starchess-core";
import type { ScFenSnapshot } from "@chess-coach/starchess-core/engine";
import { foldBeliefStates, projectBeliefs, seedBeliefStates } from "../src/beliefs";
import type { BeliefStates } from "../src/beliefs";
import { openGame, seedGame, settleGame } from "../src/game-session";
import type { GameTransition } from "../src/game-session";
import { decodeObservation } from "../src";
import { causalBoard } from "./causal-fixture";
import { fixture } from "./fixture";
import { recipientRun } from "./recipient-fixture";

const opening = (): ScFenSnapshot =>
  causalBoard([["a1", "b", "w"], ["h1", "k", "w"], ["a8", "k", "b"], ["g7", "p", "b"], ["f5", "n", "b"]]);

const fold = (beliefs: BeliefStates, transition: GameTransition): void => {
  foldBeliefStates(beliefs, {
    session: { snapshot: transition.session.snapshot },
    native: transition.native.kind === "opened"
      ? { kind: "opened", value: { result: transition.native.value.result } }
      : { kind: "settled", value: { result: transition.native.value.result } },
  });
};

test("session-owned folds match an independent host fold through the same transitions", () => {
  const snapshot = opening();
  let session = seedGame(snapshot, { w: 12, b: 12 });
  let beliefs: BeliefStates = seedBeliefStates(snapshot);

  const opened = openGame(session);
  fold(beliefs, opened);
  session = opened.session;

  const settled = settleGame(session, { w: [{ kind: "classical", timing: "C", color: "w", from: "a1", to: "h8" }], b: [] });
  fold(beliefs, settled);
  session = settled.session;

  for (const side of ["w", "b"] as const) {
    expect(projectBeliefs(session.beliefs, side)).toEqual(projectBeliefs(beliefs, side));
  }
});

test("every produced observation carries the projection of the session beliefs for its side", () => {
  const run = recipientRun(opening(), [{ kind: "classical", timing: "C", color: "w", from: "a1", to: "h8" }]);
  expect(run.settled.w.batch.observation.beliefs).toEqual(projectBeliefs(run.beliefs, "w"));
  expect(run.settled.b.batch.observation.beliefs).toEqual(projectBeliefs(run.beliefs, "b"));
  expect(run.opened.w.batch.observation.beliefs).toEqual(projectBeliefs(seedBeliefStates(run.native.snapshot), "w"));
});

test("the seed projection is a home-rank posterior with an empty account", () => {
  const states = seedBeliefStates(opening());
  const known = knownForTurn(0);
  for (const [side, focus] of [["w", "e8"], ["b", "e1"]] as const) {
    expect(projectBeliefs(states, side)).toEqual({
      cc: { focus, strength: 0, dist: [{ square: focus, p: 1 }] },
      runners: [], attackers: [],
      kvs: { known, scouted: 0, captured: 0, gap: known },
    });
  }
});

test("an opened transition without a chip ply folds nothing and a settle folds exactly once", () => {
  const snapshot = opening();
  const parent = seedGame(snapshot, { w: 12, b: 12 });
  const opened = openGame(parent);
  if (opened.native.kind !== "opened") throw new Error("fixture: expected an opened transition");
  expect(opened.native.value.result.asResolve ?? null).toBe(null);
  for (const side of ["w", "b"] as const) {
    expect(projectBeliefs(opened.session.beliefs, side)).toEqual(projectBeliefs(parent.beliefs, side));
  }
  const settled = settleGame(opened.session, { w: [{ kind: "classical", timing: "C", color: "w", from: "a1", to: "h8" }], b: [] });
  expect(projectBeliefs(settled.session.beliefs, "w")).not.toEqual(projectBeliefs(parent.beliefs, "w"));
  // Purity: the parent's own beliefs survive a transition untouched.
  expect(projectBeliefs(parent.beliefs, "w")).toEqual(projectBeliefs(seedBeliefStates(snapshot), "w"));
});

test("dishonest belief projections fail observation semantics", () => {
  const honest = fixture();
  const withBeliefs = (beliefs: unknown, turn = honest.turn): string => {
    const input = fixture();
    input.beliefs = beliefs as typeof input.beliefs;
    input.turn = turn;
    // A moved clock must stay consistent with the sighting ledger it reports.
    input.memory = input.memory.map(entry => ({ ...entry, observedTurn: turn }));
    return JSON.stringify(input);
  };
  expect(() => decodeObservation(JSON.stringify(honest))).not.toThrow();

  // CC posterior must be a positive probability mass.
  expect(() => decodeObservation(withBeliefs({ ...honest.beliefs, cc: { ...honest.beliefs.cc, dist: [{ square: "e8", p: 0.5 }] } }))).toThrow();
  expect(() => decodeObservation(withBeliefs({ ...honest.beliefs, cc: { ...honest.beliefs.cc, dist: [{ square: "e8", p: 0 }] } }))).toThrow();
  expect(() => decodeObservation(withBeliefs({ ...honest.beliefs, cc: { focus: "e8", strength: 0, dist: [{ square: "e8", p: 0.5 }, { square: "e8", p: 0.5 }] } }))).toThrow();

  // Ghost possibilities may stand on our own mine but never on our own unit.
  expect(() => decodeObservation(withBeliefs({ ...honest.beliefs, runners: [{ seenAt: "d5", seenTurn: 1, possible: ["a4"], confidence: 1 }] }))).not.toThrow();
  expect(() => decodeObservation(withBeliefs({ ...honest.beliefs, runners: [{ seenAt: "d5", seenTurn: 1, possible: ["d2"], confidence: 1 }] }))).toThrow();
  // A revealed battleship proves the runner is not there.
  expect(() => decodeObservation(withBeliefs({ ...honest.beliefs, runners: [{ seenAt: "d5", seenTurn: 1, possible: ["h8"], confidence: 1 }] }))).toThrow();
  // Unsorted possibilities and sub-floor or future sightings are noise.
  expect(() => decodeObservation(withBeliefs({ ...honest.beliefs, runners: [{ seenAt: "d5", seenTurn: 1, possible: ["d5", "a4"], confidence: 1 }] }))).toThrow();
  expect(() => decodeObservation(withBeliefs({ ...honest.beliefs, runners: [{ seenAt: "d5", seenTurn: 1, possible: ["d5"], confidence: 0.19 }] }))).toThrow();
  expect(() => decodeObservation(withBeliefs({ ...honest.beliefs, runners: [{ seenAt: "d5", seenTurn: 2, possible: ["d5"], confidence: 1 }] }))).toThrow();

  // Attacker facts age out and never come from the future.
  expect(() => decodeObservation(withBeliefs({ ...honest.beliefs, attackers: [{ at: "a5", piece: "r", turn: 0 }] }, 5))).toThrow();
  expect(() => decodeObservation(withBeliefs({ ...honest.beliefs, attackers: [{ at: "a5", piece: "r", turn: 6 }] }, 5))).toThrow();
  expect(() => decodeObservation(withBeliefs({ ...honest.beliefs, attackers: [{ at: "a5", piece: "r", turn: 4 }] }, 5))).not.toThrow();

  // The known-vs-seen account is one identity.
  expect(() => decodeObservation(withBeliefs({ ...honest.beliefs, kvs: { known: 10, scouted: 3, captured: 0, gap: 10 } }))).toThrow();
});
