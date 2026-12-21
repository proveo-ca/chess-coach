// SPEC: _spec/ml-human-proxy.puml
import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { initializeGame, openGame, seedGame, settleGame } from "../../../packages/contracts/src/game-session";
import { replayMatchHistoryGame } from "../../../packages/runtime/src/ladder/match-history";
import { matchHistoryFixture } from "../../../packages/runtime/tests/ladder-fixture";
import { repositoryScratch } from "../../../packages/runtime/tests/repository-scratch";
import { formatScFen, normalizeSnapGas } from "../../../packages/starchess-core/src";
import { encodeRankingInput } from "../../../packages/starchess-ml/src/ranker";
import { Ranker } from "../ranker";
import { loadHumanProxy, proxyPool } from "./human-proxy";
import { measureImitation, splitHumanGames, trainHumanProxy } from "./train-human-proxy";

function game(day: number, result: "win" | "loss" | "draw", playerColor: "w" | "b" = "w") {
  const { snapshot, bank } = initializeGame();
  const winner = result === "win" ? playerColor : playerColor === "w" ? "b" : "w";
  const ccLives = result === "draw" ? { w: 3, b: 3 } : winner === "w" ? { w: 3, b: 2 } : { w: 2, b: 3 };
  const start = seedGame({ ...snapshot, turn: 44, ccLives }, bank);
  const w = { color: "w", timing: "C", kind: "classical", from: "f2", to: day === 1 ? "f3" : "f4" } as const;
  const b = { color: "b", timing: "C", kind: "classical", from: "d7", to: "d6" } as const;
  const end = settleGame(openGame(start).session, { w: [w], b: [b] }).session;
  return {
    id: "game-" + day, playerName: "private-name", playerColor, result, endedAt: new Date(Date.UTC(2026, 9, day)).toISOString(),
    scfens: [start, end].map(s => formatScFen(normalizeSnapGas(s.snapshot))),
    resolves: [{ queue: [{ ...w, seq: 0 }, { ...b, seq: 1 }] }],
  };
}

test("the split collapses export overlaps and groups repeated trajectories across the cutoff", () => {
  const early = game(1, "win");
  const late = { ...early, id: "repeated", endedAt: game(5, "win").endedAt };
  const split = splitHumanGames({ games: [late, early, game(3, "draw"), early, game(2, "loss")] });
  expect(split.replay.duplicates).toBe(1);
  expect(split.training.map(x => x.game.result)).toEqual(["loss", "draw"]);
  expect(split.repeated.map(x => x.game)).toEqual([early]);
  expect(split.validation.map(x => x.game)).toEqual([late]);
  expect(() => splitHumanGames({ games: [early, { ...early, result: "draw" }] })).toThrow("Conflicting");
  const oversized = { ...early, resolves: [{ queue: Array(131).fill(early.resolves[0]!.queue[0]) }] };
  expect(() => splitHumanGames({ games: [oversized, late] })).toThrow("Oversized");
  const invalid = { ...early, resolves: [{ queue: [{ ...early.resolves[0]!.queue[0], extra: 42 }] }] };
  expect(() => splitHumanGames({ games: [invalid, late] })).toThrow("Malformed proxy action");
});

test("labels belong to the recorded player even for a Black loss", () => {
  const black = game(1, "loss", "b");
  const { training } = splitHumanGames({ games: [black, game(2, "draw")] });
  const decision = training[0]!.decisions[0]!;
  expect(JSON.parse(decision.observation).side).toBe("b");
  expect(decision.target).toEqual([{ color: "b", timing: "C", kind: "classical", from: "d7", to: "d6" }]);
});

test("different discarded suffixes cannot leak the same verified decisions across splits", () => {
  const partial = (day: number) => {
    const end = game(day, "win");
    const start = matchHistoryFixture();
    return { ...end, resolves: [...start.resolves, ...end.resolves],
      scfens: [...start.scfens, end.scfens.at(-1)] };
  };
  const split = splitHumanGames({ games: [partial(1), game(2, "draw"), partial(3)] }, true);
  expect(split.replay).toMatchObject({ partialGames: 2, skippedResolutions: 2 });
  expect(split.repeated[0]!.decisions).toHaveLength(2);
  expect(split.training.map(x => x.game.result)).toEqual(["draw"]);
  expect(split.validation[0]!.trajectory).toBe(split.repeated[0]!.trajectory);
});

test("legacy replay allows only the spent marker and discards a mismatching decision", () => {
  const legacy = game(1, "win");
  legacy.scfens[1] += "|U:f3";
  expect(replayMatchHistoryGame(legacy, () => {}).truncatedAt).toBe(1);
  let markers = 0;
  let decisions = 0;
  const run = () => replayMatchHistoryGame(legacy, () => decisions++, { onSpecialsUsedDifference() { markers++; } });
  expect(run().truncatedAt).toBeNull();
  expect([markers, decisions]).toEqual([1, 1]);
  legacy.scfens[1] = legacy.scfens[1]!.replace("|32|", "|31|");
  expect(run().truncatedAt).toBe(1);
  expect([markers, decisions]).toEqual([1, 1]);
});

test("missing recorded actions remain in imitation denominators and cannot inflate top five", () => {
  const parent = openGame(initializeGame()).session;
  const observation = JSON.stringify(parent.recipients.w.observation);
  const pool = proxyPool(observation).slice(0, 3);
  const input = encodeRankingInput(observation, pool.map(row => row.row));
  const actual = [{ kind: "stimStep", timing: "B", from: "g7", to: "g8", color: "w", promotion: "r" }] as const;
  expect(measureImitation(new Ranker(), [{ input, teacher: -1, target: actual, plans: pool.map(row => row.plan) }]))
    .toMatchObject({ decisions: 1, generated: 0, top1: 0, top5: 0, promotion: { actual: 1, sameDestination: 0 },
      stimStep: { actual: 1, matched: 0 } });
});

test("player labels include losses and draws, with deterministic private checkpoints and strict drift checks", async () => {
  const root = repositoryScratch("proxy-training-");
  const path = join(root, "history.json");
  const games = [game(1, "win"), game(2, "loss", "b"), game(3, "draw")];
  writeFileSync(path, JSON.stringify({ games }));
  const result = await trainHumanProxy(path, root);
  expect(result.trainingLoss).toHaveLength(result.settings.epochs);
  expect(result.coveredValidationLoss).toHaveLength(result.settings.epochs);
  expect(result).toMatchObject({ completeGames: 3, partialGames: 0, trainingGames: 2, validationGames: 1,
    playerColors: { w: 2, b: 1 }, decisions: { win: 1, draw: 1, loss: 1 }, imitation: { humanProxy: { decisions: 1 } } });
  const copy = await trainHumanProxy(path, repositoryScratch("proxy-repeat-"));
  expect(copy.modelId).toBe(result.modelId);
  expect((await loadHumanProxy(join(root, "proxy.json"))).modelId).toBe(result.modelId);
  const health = readFileSync(join(root, "health.json"), "utf8");
  expect(health).not.toContain("private-name");
  expect(health).not.toContain("SCFEN");
  games[0]!.scfens[1] = games[0]!.scfens[1]!.replace("|32|", "|31|");
  writeFileSync(path, JSON.stringify({ games }));
  const failed = repositoryScratch("proxy-drift-");
  await expect(trainHumanProxy(path, failed)).rejects.toThrow("replay drift");
  expect(JSON.parse(readFileSync(join(failed, "health.json"), "utf8")).stage).toBe("failed");
  const partial = await trainHumanProxy(path, repositoryScratch("proxy-partial-"), true);
  expect(partial).toMatchObject({ partialGames: 1, skippedResolutions: 1, decisions: { win: 0, draw: 1, loss: 1 } });
});
