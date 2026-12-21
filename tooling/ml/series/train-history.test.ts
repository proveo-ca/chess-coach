// SPEC: _spec/ml-architecture-series.puml
import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { initializeGame, openGame, seedGame, settleGame } from "../../../packages/contracts/src/game-session";
import { injectedCandidateRow } from "../../../packages/contracts/src/plan";
import { repositoryScratch } from "../../../packages/runtime/tests/repository-scratch";
import { formatScFen, normalizeSnapGas } from "../../../packages/starchess-core/src";
import { encodePolicyPlans } from "../../../packages/starchess-ml/src/policy";
import { chronologicalGames, labelWinner, loadTrainingCandidate, trainHistory } from "./train-history";
import { TrainingHealth } from "./training-health";
import { renderHealth } from "./training-report";

function lastTurn(earlier: boolean) {
  const { snapshot, bank } = initializeGame();
  const start = seedGame({ ...snapshot, turn: 44, ccLives: { w: 3, b: 2 } }, bank);
  const move = { color: "w", timing: "C", kind: "classical", from: "f2", to: earlier ? "f3" : "f4" } as const;
  const end = settleGame(openGame(start).session, { w: [move], b: [] }).session;
  return {
    result: "win" as const, playerColor: "w" as const, playerName: "private-player",
    endedAt: earlier ? "2026-12-12T00:00:00Z" : "2026-12-13T00:00:00Z",
    scfens: [start, end].map(state => formatScFen(normalizeSnapGas(state.snapshot))),
    resolves: [{ queue: [{ ...move, seq: 0 }] }],
  };
}

test("the split counts distinct complete games in chronological order", () => {
  const health = new TrainingHealth();
  const early = lastTurn(true);
  const late = lastTurn(false);
  const games = chronologicalGames({ games: [late, early, late, { ...early, result: "draw" }] }, health);
  expect(games).toEqual([early, late]);
  expect(health).toMatchObject({ duplicates: 1, draws: 1, holdoutGames: 1 });
  const otherQueue = { ...early, resolves: [{ queue: [] }] };
  expect(chronologicalGames({ games: [early, otherQueue] }, new TrainingHealth())).toHaveLength(2);
  expect(() => chronologicalGames({ games: [early, early] }, new TrainingHealth())).toThrow("distinct");
});

test("a supplied target cannot raise either natural coverage measure", () => {
  const health = new TrainingHealth();
  const parent = openGame(initializeGame()).session;
  const observation = JSON.stringify(parent.recipients.w.observation);
  const move = { color: "w", timing: "C", kind: "classical", from: "f2", to: "f4" } as const;
  const target = injectedCandidateRow([move], "w");
  const pool = encodePolicyPlans([[], [move]], "w");
  const injected = labelWinner(pool.slice(0, 1), 1, target, observation, health.player);
  expect(injected).toMatchObject({ injected: true, teacher: 1 });
  expect(health.player).toMatchObject({ decisions: 1, injected: 1, expanded: 0, original: 0 });
  expect(labelWinner(pool, 1, target, observation, health.player)?.injected).toBe(false);
  expect(health.player).toMatchObject({ decisions: 2, injected: 1, expanded: 1, original: 0 });
  expect(pool).toHaveLength(2);
});

test("Review export trains a new checkpoint and writes aggregate health through the normal entry point", async () => {
  const directory = repositoryScratch("training-health-");
  const path = join(directory, "history.json");
  writeFileSync(path, JSON.stringify({ games: [lastTurn(false), lastTurn(true)] }));
  const health = await trainHistory(path, directory, 0);
  expect(health).toMatchObject({ status: "complete", verifiedGames: 2, player: { decisions: 2 }, validation: { decisions: 1 } });
  expect(health.epochs).toHaveLength(health.settings.epochs);
  expect(health.finalLoss).toHaveLength(health.settings.epochs);
  expect(health.modelId).not.toBe(health.parentModelId);
  const checkpoint = join(directory, "candidate.json");
  expect((await loadTrainingCandidate(checkpoint)).modelId).toBe(health.modelId!);
  const damaged = { ...JSON.parse(readFileSync(checkpoint, "utf8")), policyId: "invalid" };
  writeFileSync(checkpoint, JSON.stringify(damaged));
  await expect(loadTrainingCandidate(checkpoint)).rejects.toThrow("Policy digest mismatch");
  const summary = readFileSync(join(directory, "health.json"), "utf8");
  expect(JSON.parse(summary).status).toBe("complete");
  const html = readFileSync(join(directory, "health.html"), "utf8");
  expect(html).toContain("Held-out play");
  expect(html).not.toContain('http-equiv="refresh"');
  expect(renderHealth(new TrainingHealth())).toContain('http-equiv="refresh"');
  expect(html + summary).not.toContain("private-player");
  expect(html + summary).not.toContain("SCFEN|");
});

test("a divergent game stops the run before a checkpoint is produced", async () => {
  const directory = repositoryScratch("training-drift-");
  const game = lastTurn(true);
  game.scfens[1] = game.scfens[0]!;
  const path = join(directory, "history.json");
  writeFileSync(path, JSON.stringify({ games: [game, lastTurn(false)] }));
  await expect(trainHistory(path, directory, 0)).rejects.toThrow("Replay drift");
  const health = JSON.parse(readFileSync(join(directory, "health.json"), "utf8"));
  expect(health).toMatchObject({ status: "failed", verifiedGames: 0, player: { decisions: 0 } });
  expect(health.failure).toContain("Replay drift");
  expect(existsSync(join(directory, "candidate.json"))).toBe(false);
});
