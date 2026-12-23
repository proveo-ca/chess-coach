// SPEC: _spec/ml-tutorial-curriculum.puml
import { expect, test } from "bun:test";
import { livePlayAttack1 } from "../../../apps/starchess/src/tutorial/steps/live-play/live-play-attack-1";
import { livePlayAttack4 } from "../../../apps/starchess/src/tutorial/steps/live-play/live-play-attack-4";
import { livePlayDefense3 } from "../../../apps/starchess/src/tutorial/steps/live-play/live-play-defense-3";
import { openGame, seedGame, settleGame, type GameSession } from "../../../packages/contracts/src/game-session";
import { mulberry32, parseScFen } from "../../../packages/starchess-core/src";
import {
  placementToMap,
  type ScActionInput,
  type Square,
  type StarChessColor,
} from "../../../packages/starchess-core/src/engine";
import { loadFrozenModel, planMl, TUTORIAL_PLANNING_PROFILE } from "../../../packages/starchess-ml/src";
import { snapshotContext } from "./panel";

type Plan = readonly ScActionInput[];

const move = (color: StarChessColor, from: Square, to: Square): ScActionInput =>
  ({ timing: "C", kind: "classical", color, from, to });
const board = (session: GameSession) => placementToMap(session.snapshot.placement);

function planningWindow(scfen: string, bank: GameSession["bank"]) {
  const snapshot = parseScFen(scfen);
  const reply = (snapshot.queue?.actions ?? []).map(({ seq: _seq, ...action }) => action);
  const parent = openGame(seedGame({
    ...snapshot, gas: { ...snapshot.gasIncome }, queue: { actions: [] },
  }, bank)).session;
  return { parent, reply };
}

function advance(parent: GameSession, w: Plan, b: Plan): GameSession {
  const settled = settleGame(parent, { w, b }).session;
  return settled.phase === "terminal" ? settled : openGame(settled).session;
}

const takeHoverbike: Plan = [
  { timing: "B", kind: "stimStep", color: "w", from: "f2", to: "f3" },
  move("w", "f3", "e4"),
];

test("frozen ML can secure the last CC hit point by taking the Hoverbike in Defense III", () => {
  const { scfen, stored } = livePlayDefense3.board;
  const { parent, reply } = planningWindow(scfen, { w: stored, b: stored });
  const model = loadFrozenModel();
  const context = () => snapshotContext(parent, "w", mulberry32(13));
  const visibilityOnly = planMl(parent.snapshot, context(), model, { visibleMines: true });
  const tactical = planMl(parent.snapshot, context(), model, { visibleMines: true, marineCapture: true });
  const control = advance(parent, visibilityOnly, reply);
  const challenger = advance(parent, tactical, reply);

  expect(control.snapshot.ccLives.w).toBe(1);
  expect(board(control).get("f2")).toEqual({ color: "b", type: "n" });
  expect(tactical).toEqual(takeHoverbike);
  expect(challenger.snapshot.ccLives.w).toBe(1);
  expect(board(challenger).get("e4")).toEqual({ color: "w", type: "p" });
  expect(board(challenger).get("f2")).toBeUndefined();
  expect(challenger.bank.w).toBeGreaterThan(control.bank.w);
});

test("preventing lethal CC damage outweighs a higher-value competing gas capture", () => {
  const fen = "SCFEN|k7/8/8/8/1q2n3/8/2P1PP1P/7K|1|13|P|G:11:11|Q:w:;b:C=e4f2";
  const { parent, reply } = planningWindow(fen, { w: 4, b: 4 });
  const takeBattleShip: Plan = [
    { timing: "B", kind: "stimStep", color: "w", from: "c2", to: "c3" },
    move("w", "c3", "b4"),
  ];
  const selected = planMl(parent.snapshot, snapshotContext(parent, "w", mulberry32(13)),
    loadFrozenModel(), TUTORIAL_PLANNING_PROFILE);
  expect(selected).toEqual(takeHoverbike);
  const urgent = advance(parent, takeHoverbike, reply);
  const largerCapture = advance(parent, takeBattleShip, reply);
  expect(urgent.snapshot.ccLives.w).toBe(1);
  expect(board(urgent).get("b4")).toEqual({ color: "b", type: "q" });
  expect(board(largerCapture).get("b4")).toEqual({ color: "w", type: "p" });
  expect(largerCapture.snapshot.ccLives.w).toBe(0);
});

test("frozen ML preserves the Marine when its advance crosses a lit hostile mine", () => {
  const fen = "SCFEN|k7/8/8/8/8/8/4P3/4K3|5|33|P|G:11:11|Q:w:;b:";
  const model = loadFrozenModel();
  const minePlan = move("w", "e2", "e4");
  const { parent: clear } = planningWindow(fen, { w: 0, b: 0 });
  const { parent: mined } = planningWindow(`${fen}|M:w:;b:e3`, { w: 0, b: 0 });
  expect(mined.recipients.w.observation.cells.find(cell => cell.square === "e3")?.visibility).toBe("lit");

  const choose = (parent: GameSession) => planMl(parent.snapshot,
    snapshotContext(parent, "w", mulberry32(13)), model, { visibleMines: true });
  const surviving = (parent: GameSession, plan: Plan) =>
    [...board(advance(parent, plan, [])).values()].some(piece => piece.color === "w" && piece.type === "p");
  expect(surviving(clear, [minePlan])).toBe(true);
  expect(surviving(mined, [minePlan])).toBe(false);
  expect(surviving(mined, choose(mined))).toBe(true);
});

test("the Attack IV mine earns credit when the Tank crosses its lane", () => {
  const { scfen, stored } = livePlayAttack4.board;
  const { parent, reply } = planningWindow(scfen, { w: stored, b: stored });
  const onTurn13 = advance(parent, [
    move("w", "e2", "e3"),
    { timing: "F", kind: "siegeMode", color: "w", from: "e2" },
    { timing: "B", kind: "stimStep", color: "w", from: "c2", to: "c3" },
  ], reply);
  const capture = move("w", "d4", "c5");
  const mine: ScActionInput = { timing: "B", kind: "spiderMine", color: "w", from: "a3" };
  const hoverbikeReply = [move("b", "c5", "d3")];
  const withMine = advance(onTurn13, [capture, mine], hoverbikeReply);
  const withoutMine = advance(onTurn13, [capture], hoverbikeReply);
  const tankReply = (to: Square): Plan => [
    { timing: "B", kind: "deploy", color: "b", from: "b7", to: "a6", unit: "r" },
    { timing: "B", kind: "stimStep", color: "b", from: "b6", to: "b5" },
    move("b", "a6", to),
  ];
  const vacate = [move("w", "a3", "c2")];
  expect(board(advance(withMine, vacate, tankReply("a1"))).get("a1")).toBeUndefined();
  expect(board(advance(withoutMine, vacate, tankReply("a1"))).get("a1")).toEqual({ color: "b", type: "r" });
  expect(board(advance(withMine, vacate, tankReply("a5"))).get("a5")).toEqual({ color: "b", type: "r" });
});

test("a witnessed dark shooter stays in the recipient history until the square is contradicted", () => {
  const fen = "SCFEN|2R1k3/8/8/8/8/8/8/4K3|5|33|P|G:11:11|Q:w:;b:";
  const { parent } = planningWindow(fen, { w: 4, b: 4 });
  const observation = parent.recipients.b.observation;
  expect(observation.cells.find(cell => cell.square === "c8")?.visibility).toBe("unknown");
  expect(observation.beliefs.attackers).toEqual([{ at: "c8", piece: "r", turn: 5 }]);

  const next = advance(parent, [move("w", "c8", "c4")], [move("b", "e8", "d8")]);
  expect(next.recipients.b.observation.cells.find(cell => cell.square === "c8")).toEqual({
    square: "c8", piece: null, visibility: "lit",
  });
  expect(next.recipients.b.observation.beliefs.attackers).toEqual([]);
});

test("Attack I clears the blocker without moving the Mecha off its CC line", () => {
  const { scfen } = livePlayAttack1.board;
  const snapshot = parseScFen(scfen);
  const { parent, reply } = planningWindow(scfen, snapshot.stored!);
  const tank = advance(parent, [move("w", "b1", "b7")], reply);
  const mecha = advance(parent, [move("w", "h1", "b7")], reply);
  expect(tank.snapshot.ccLives).toEqual({ w: 3, b: 0 });
  expect(mecha.snapshot.ccLives).toEqual({ w: 3, b: 1 });
});

test("clearing a CC line earns full credit when it also prevents promotion", () => {
  const fen = "SCFEN|1R6/8/8/8/3k4/3P4/1p6/B6K|14|33|P|G:22:22|Q:w:;b:|S:b8";
  const { parent } = planningWindow(fen, { w: 4, b: 4 });
  const promote: Plan = [{ ...move("b", "b2", "b1"), promotion: "q" }];
  const cleared = advance(parent, [move("w", "b8", "b2")], promote);
  const idle = advance(parent, [], promote);
  expect(cleared.snapshot.ccLives).toEqual({ w: 3, b: 2 });
  expect(board(cleared).get("b1")).toBeUndefined();
  expect(idle.snapshot.ccLives.b).toBe(2);
  expect(board(idle).get("b1")).toEqual({ color: "b", type: "q" });
});
