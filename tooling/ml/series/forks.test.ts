// SPEC: _spec/ml-challenger.puml
import { test, expect } from "bun:test";
import { causalBoard } from "../../../packages/contracts/tests/causal-fixture";
import { openGame, seedGame } from "../../../packages/contracts/src/game-session";
import { PARAMS } from "../../../packages/starchess-ml/src/sequence";
import { defenses, forkDefense } from "./forks";

test("a verified parent yields independent blocks, Hoverbikes and mine branches with the same first attack", () => {
  const snap = causalBoard([["d6", "p", "w"], ["e1", "k", "w"], ["e8", "k", "b"], ["d8", "n", "b"], ["f7", "n", "b"]], { turn: 43 });
  const parent = openGame(seedGame(snap, snap.stored!)).session;
  const before = JSON.stringify(parent);
  const w = [{ kind: "stimStep", timing: "B", from: "d6", to: "d7", color: "w" }] as const;
  const branches = forkDefense(parent, "w", { w, b: [] }, new Float64Array(PARAMS), 23);
  expect(branches.map(x => x.branch).sort()).toEqual(["bike", "block", "mine", "recorded"]);
  expect(new Set(branches.map(x => x.digest)).size).toBeGreaterThan(1);
  for (const row of branches) {
    expect(row.frames[0]!.w).toEqual(w);
    expect(row.frames.length).toBe(2);
    expect(row.frames[1]!.w).not.toBe(w);
  }
  expect(JSON.stringify(parent)).toBe(before);
});

test("a hidden runner outside memory does not offer an oracle defense", () => {
  const snap = causalBoard([["a6", "p", "w"], ["e1", "k", "w"], ["h8", "k", "b"]]);
  const parent = openGame(seedGame(snap, snap.stored!)).session;
  expect(defenses(parent, "b").size).toBe(0);
});
