// SPEC: _spec/ml-live-evaluation.puml
import { expect, test } from "bun:test";
import { createCanonicalGame, MAX_GAME_TURNS, type ScFenSnapshot } from "@chess-coach/starchess-core/engine";
import { seedGame } from "../../contracts/src/game-session";
import {
  COMPONENT_KEYS, evaluateLive, evaluateObservation, evaluatePosition, MINERAL_POINTS,
  TERMINAL_POINTS, type Evaluation,
} from "../src/evaluation";

const { snapshot } = createCanonicalGame();
const bank = snapshot.stored!;
const position = (placement: string, changes: Partial<ScFenSnapshot> = {}): ScFenSnapshot =>
  ({ ...snapshot, placement, ...changes });

function checkSum(score: Evaluation) {
  const points = COMPONENT_KEYS.map(key => score.components[key]);
  expect(points.every(Number.isSafeInteger)).toBe(true);
  expect(points.reduce((sum, n) => sum + n, 0)).toBe(score.total);
}

test("standard openings start at zero, and both perspectives reconcile with the recipient contract", () => {
  const session = seedGame(snapshot, bank);
  for (const side of ["w", "b"] as const) {
    const live = evaluateLive(snapshot, side, bank[side]);
    expect(live).toEqual(evaluateObservation(session.recipients[side].observation));
    expect(live).toMatchObject({ total: 0, scope: "recipient", outcome: null });
    expect(evaluatePosition(snapshot, bank, side)).toMatchObject({ total: 0, scope: "full", outcome: null });
    checkSum(live);
  }
});

test("mirror, reverse perspective and replay preserve integer component arithmetic", () => {
  const original = position("3k4/6p1/3P4/4R3/8/8/8/5K2", {
    ccLives: { w: 2, b: 1 }, gas: { w: 1, b: 0 }, siegedTanks: ["e5"], mines: [{ color: "b", at: "d7" }],
  });
  const mirror = position("5k2/8/8/8/4r3/3p4/6P1/3K4", {
    ccLives: { w: 1, b: 2 }, gas: { w: 0, b: 1 }, siegedTanks: ["e4"], mines: [{ color: "w", at: "d2" }],
  });
  const gold = { w: 7, b: 2 };
  const ours = evaluatePosition(original, gold, "w");
  const theirs = evaluatePosition(original, gold, "b");
  expect(evaluatePosition(original, gold, "w")).toEqual(ours);
  expect(evaluatePosition(mirror, { w: 2, b: 7 }, "b").components).toEqual(ours.components);
  for (const key of COMPONENT_KEYS) expect(ours.components[key] + theirs.components[key]).toBe(0);
  checkSum(ours);
  checkSum(theirs);
});

test("a three-mineral deployment converts bank into supply exactly once", () => {
  const deployed = position("4k3/2pppp2/8/8/8/8/2PPPP2/3NK3");
  const result = evaluatePosition(deployed, { w: 0, b: 3 }, "w");
  expect(result.components.bank).toBe(-3 * MINERAL_POINTS);
  expect(result.components.supply).toBe(3 * MINERAL_POINTS);
  expect(result.components.bank + result.components.supply).toBe(0);
  checkSum(result);
});

test("gas unlocks an imminent promotion, and a hostile mine lowers its value", () => {
  const runner = position("4k3/8/6P1/8/8/8/8/4K3");
  const mined = { ...runner, mines: [{ at: "g7", color: "b" }] } as const;
  const spent = { ...runner, gas: { w: 0, b: 1 } };
  const active = evaluatePosition(runner, bank, "w").components;
  const blocked = evaluatePosition(mined, bank, "w").components;
  const idle = evaluatePosition(spent, bank, "w").components;
  expect(active.positioning).toBeGreaterThan(idle.positioning);
  expect(active.positioning).toBeGreaterThan(blocked.positioning);
  expect(active.defense).toBeGreaterThan(blocked.defense);
  expect(active.gas - idle.gas).toBe(20);
});

test("siege coverage enables a long CC check and losing the penultimate life carries a premium", () => {
  const tank = position("4k3/8/8/8/4R3/8/8/4K3");
  const mobile = evaluatePosition(tank, bank, "w").components;
  const siege = evaluatePosition({ ...tank, siegedTanks: ["e4"] }, bank, "w").components;
  expect(siege.vision).toBeGreaterThan(mobile.vision);
  expect(siege.defense).toBeGreaterThan(mobile.defense);
  const cc = (b: number) => evaluatePosition({ ...tank, ccLives: { w: 3, b } }, bank, "w").components.cc;
  expect(cc(1) - cc(2)).toBeGreaterThan(cc(2) - cc(3));
});

test("a terminal loss outranks material, and the turn cap resolves by CC HP", () => {
  const rich = position("4k3/8/8/8/8/8/QQQQQQQQ/4K3");
  expect(evaluatePosition(rich, bank, "w").total).toBeGreaterThan(0);
  for (const [w, b, turn, expected] of [[0, 1, 9, -TERMINAL_POINTS], [0, 0, 9, 0],
    [1, 2, MAX_GAME_TURNS, -TERMINAL_POINTS], [2, 2, MAX_GAME_TURNS, 0],
    [3, 1, MAX_GAME_TURNS, TERMINAL_POINTS]] as const) {
    const result = evaluatePosition({ ...rich, turn, ccLives: { w, b } }, bank, "w");
    expect(result.total).toBe(expected);
    expect(result.outcome).toBe(expected === 0 ? "draw" : expected < 0 ? "loss" : "win");
    checkSum(result);
  }
});

test("live scores ignore hidden units, gas, bank, HP, enemy mines and simultaneous plans", () => {
  const changed = position("k6r/2pppp2/6q1/8/8/8/2PPPP2/4K3", {
    gas: { w: 1, b: 0 }, stored: { w: 3, b: 12 }, ccLives: { w: 3, b: 1 }, siegedTanks: ["h8"],
    mines: [{ color: "b", at: "d6" }],
    queue: { actions: [{ kind: "classical", color: "b", timing: "C", from: "d7", to: "d5", seq: 0 }] },
  });
  expect(evaluateLive(changed, "w", 3)).toEqual(evaluateLive(snapshot, "w", 3));
  expect(evaluatePosition(changed, changed.stored!, "w").total).not.toBe(0);
  expect(evaluateLive({ ...changed, ccLives: { w: 3, b: 0 } }, "w", 3)).toEqual(evaluateLive(snapshot, "w", 3));
  const visible = position("k6r/2pppp2/8/8/3q4/8/2PPPP2/4K3");
  expect(evaluateLive(visible, "w", 3).total).toBeLessThan(0);
});
