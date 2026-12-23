// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml, _spec/observations.puml
import { expect, test } from "bun:test";
import { initializeGame, openGame, seedGame, settleGame } from "@chess-coach/contracts/game-session";
import { causalBoard } from "../../contracts/tests/causal-fixture";
import { createObservationHistory, type MlObservationHistory } from "../src/observation-history";

test("incremental ML observations match the ladder after a paid deployment", () => {
  const initial = initializeGame();
  const first = openGame(initial).session;
  const tracker = createObservationHistory();
  expect(tracker.observe(first.snapshot, "w", first.bank, { opening: initial.snapshot, turns: [] })?.observationJson)
    .toBe(JSON.stringify(first.recipients.w.observation));

  const deployed = settleGame(first, {
    w: [{ kind: "deploy", timing: "B", color: "w", from: "e1", to: "f1", unit: "n" }],
    b: [],
  });
  if (deployed.native.kind !== "settled") throw new Error("Expected a settled deployment");
  const next = openGame(deployed.session).session;
  const history = {
    opening: initial.snapshot,
    turns: [{ actions: deployed.native.value.result.queue, next: deployed.session.snapshot }],
  };
  const observed = tracker.observe(next.snapshot, "w", next.bank, history);
  expect(observed?.observationJson).toBe(JSON.stringify(next.recipients.w.observation));
  expect(observed?.kvs).toEqual(next.beliefs.kvs.perSide.w);
});

test("turn-open chip plies retain the ladder observation in both colors", () => {
  const initial = seedGame(causalBoard([["a1", "k", "w"], ["b1", "k", "b"]]), { w: 5, b: 5 });
  const opened = openGame(initial);
  expect(opened.session.snapshot.turn).toBe(initial.snapshot.turn);
  const history: MlObservationHistory = {
    opening: initial.snapshot,
    turns: [{ actions: [], next: opened.session.snapshot }],
  };
  for (const side of ["w", "b"] as const) {
    const tracker = createObservationHistory();
    expect(tracker.observe(opened.session.snapshot, side, opened.session.bank, history)?.observationJson)
      .toBe(JSON.stringify(opened.session.recipients[side].observation));
  }
  expect(createObservationHistory().observe(opened.session.snapshot, "w", opened.session.bank, { ...history, turns: [] }))
    .toBeUndefined();
});
