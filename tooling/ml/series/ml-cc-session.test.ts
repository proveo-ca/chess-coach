// SPEC: _spec/ml-cc-tracking.puml
import { expect, test } from "bun:test";
import { initializeGame, openGame, seedGame, settleGame, type GamePlans } from "../../../packages/contracts/src/game-session";
import { causalBoard } from "../../../packages/contracts/tests/causal-fixture";
import type { LadderSideDriver, LadderSnapshotContext } from "../../../packages/runtime/src/ladder/drivers";
import { EXPERIMENT_OPENING_VERSION } from "../../../packages/runtime/src/ladder/openings";
import { schedule } from "../../../packages/runtime/src/ladder/schedule";
import type { ScActionInput, Square, StarChessColor } from "../../../packages/starchess-core/src/engine";
import { createObservationHistory, type MlObservationHistory } from "../../../packages/starchess-ml/src/observation-history";
import { runMlLadderGame } from "./ml-cc-session";

const unit = schedule(["ml", "other"], { games: 1, seeds: [{ seedIndex: 1, split: "heldOut" }] }).units[0]!;
const move = (color: StarChessColor, from: Square, to: Square): ScActionInput =>
  ({ kind: "classical", timing: "C", color, from, to });

test("only the ML seat receives the worker's view of a visible departure followed by a concealed retreat", async () => {
  const opening = causalBoard([["e1", "k", "w"], ["e4", "b", "w"], ["c6", "k", "b"]], { turn: 42 });
  const session = seedGame(opening, opening.stored!);
  for (const half of [0, 1] as const) {
    const tracker = createObservationHistory();
    const turns: MlObservationHistory["turns"][number][] = [];
    const contexts: LadderSnapshotContext[] = [];
    const expected: ReturnType<typeof tracker.observe>[] = [];
    const driver = (scriptId: string): LadderSideDriver => ({
      kind: "snapshot", scriptId, recipientObservation: true,
      plan(snapshot, context) {
        contexts.push(context);
        const { side, bank } = context;
        if (scriptId === "ml") expected.push(tracker.observe(snapshot, side, bank, { opening, turns }));
        const retreat = snapshot.turn === 42 ? move("b", "c6", "b7") : move("b", "b7", "b8");
        return { actions: side === "b" && snapshot.turn < 44 ? [retreat] : [] };
      },
    });
    const game = await runMlLadderGame(unit, half, {
      scripts: { ml: driver("ml"), other: driver("other") },
      openingSource: { version: EXPERIMENT_OPENING_VERSION, load: () => ({ session, prologue: [], prologueWindows: 0 }) },
      onReplayStep(step) {
        if (step.kind === "opened" && step.result.asResolve) turns.push({ next: step.snapshot, actions: [] });
        if (step.kind === "settled") turns.push({ next: step.snapshot, actions: step.result.queue });
      },
    }, ["ml"]);
    expect(game.status).toBe("finished");
    expect(turns).toHaveLength(4);
    const ml = contexts.filter(ctx => ctx.side === game.colourOfA);
    expect(ml).toHaveLength(3);
    for (const [index, ctx] of ml.entries()) {
      expect(expected[index]).toBeDefined();
      expect(ctx).toMatchObject(expected[index]!);
    }
    for (const ctx of contexts.filter(ctx => ctx.side !== game.colourOfA)) {
      expect(ctx).not.toHaveProperty("enemyCcLives");
      expect(ctx.ccIntel?.dist).toEqual(JSON.parse(ctx.observationJson!).beliefs.cc.dist);
    }
    if (half === 0) {
      expect(ml[1]!.ccIntel?.dist).toEqual([{ square: "b7", p: 1 }]);
      expect(ml[2]!.ccIntel!.dist.length).toBeGreaterThan(1);
    }
  }
});

test("the ladder counts a witnessed shot inside the prologue and a second shot when planning opens", async () => {
  let session = initializeGame();
  const plans: GamePlans[] = [
    { w: [move("w", "e2", "e4")], b: [move("b", "d7", "d5")] },
    { w: [{ kind: "deploy", timing: "B", color: "w", from: "e1", to: "e2", unit: "b" }, move("w", "e2", "b5")], b: [] },
    { w: [move("w", "b5", "c6")], b: [] },
    { w: [], b: [] },
  ];
  const prologue = plans.map(plan => {
    const settled = settleGame(openGame(session).session, plan);
    session = settled.session;
    return settled;
  });
  const contexts: LadderSnapshotContext[] = [];
  const pass = (scriptId: string): LadderSideDriver => ({
    kind: "snapshot", scriptId, plan(_, context) { contexts.push(context); return { actions: [] }; },
  });
  const result = await runMlLadderGame(unit, 0, {
    scripts: { ml: pass("ml"), other: pass("other") },
    openingSource: { version: EXPERIMENT_OPENING_VERSION, load: () => ({ session, prologue, prologueWindows: prologue.length }) },
  }, ["ml", "other"]);
  expect(result.status).toBe("finished");
  expect(contexts).toMatchObject([{ side: "w", enemyCcLives: 1 }, { side: "b", enemyCcLives: 3 }]);
});
