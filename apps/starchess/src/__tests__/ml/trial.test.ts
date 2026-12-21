// SPEC: _spec/ml-blind-trial.puml
import { MAX_GAME_TURNS } from "@chess-coach/starchess-core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createMatchStateFromScfen, matchReducer } from "~/app/matchReducer";
import { STAR_STARTING_SCFEN } from "~/app/seeds";
import { beginTrial, canResumeTrial, trialReport } from "~/ml/trial";

const frozen = "test-frozen";
const challenger = "test-challenger";
const diagnosticKey = "starchess_ml_trial_diagnostic_v1";
const humanKey = "starchess_ml_trial_v1";
const start = (matchId: string) => beginTrial(matchId, frozen, challenger, true);
const resume = (matchId: string) => canResumeTrial(matchId, frozen, challenger, true);
const report = () => trialReport(frozen, challenger, true);
const read = () => JSON.parse(localStorage.getItem(diagnosticKey)!);

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.removeItem(diagnosticKey);
});

describe("blinded local CPU trial", () => {
  it("persists committed sources across reloads and rejects obsolete handles", () => {
    const first = start("one")!;
    const opening = matchReducer(createMatchStateFromScfen(STAR_STARTING_SCFEN), { type: "TURN_OPEN" });
    first.record(opening.liveSnapshot.turn, first.modelId);
    expect(resume("one")).toBe(true);
    expect(resume("missing")).toBe(false);
    const reloaded = start("one")!;
    expect(reloaded.modelId).toBe(first.modelId);
    first.record(1, first.modelId);
    first.finish("win");
    reloaded.record(1, "strategic");
    reloaded.record(1, "strategic");
    expect(report()).toEqual({ blinded: true, completed: 0, target: 100, diagnostic: true });
    reloaded.finish("draw");
    reloaded.finish("loss");
    expect(read().games).toEqual([
      { matchId: "one", modelId: first.modelId, result: "draw", turns: [first.modelId, "strategic"] },
    ]);
    expect(resume("one")).toBe(false);
    expect(start("one")).toBeUndefined();
    expect(report()?.completed).toBe(1);
  });

  it("reuses the same slot after an interruption and excludes abandoned or empty games", () => {
    const abandoned = start("abandoned")!;
    abandoned.record(0, abandoned.modelId);
    const empty = start("empty")!;
    expect(empty.modelId).toBe(abandoned.modelId);
    abandoned.finish("win");
    empty.finish("loss");
    const next = start("real")!;
    expect(next.modelId).toBe(abandoned.modelId);
    expect(resume("abandoned")).toBe(false);
    expect(start("abandoned")).toBeUndefined();
    expect(start("empty")).toBeUndefined();
    expect(report()?.completed).toBe(0);
    next.record(0, "strategic");
    next.finish("win");
    expect(report()?.completed).toBe(1);
    expect(read().games).toHaveLength(1);
  });

  it("rejects gaps, inconsistent sources, and out-of-bounds turns", () => {
    for (const turn of [-1, 0, 0.5, 2, MAX_GAME_TURNS]) {
      const game = start(`invalid-${turn}`)!;
      game.record(0, game.modelId);
      game.record(turn, "strategic");
      game.finish("win");
    }
    const wrong = start("wrong-arm")!;
    wrong.record(0, wrong.modelId === frozen ? challenger : frozen);
    wrong.finish("loss");
    expect(report()?.completed).toBe(0);
    expect(read().games).toEqual([]);
  });

  it("keeps diagnostic games isolated and reveals human results only after 100 completions", () => {
    const humanBefore = localStorage.getItem(humanKey);
    const seen = new Set<string>();
    for (let i = 0; i < 100; i++) {
      const id = `synthetic-${i}`;
      const game = start(id)!;
      seen.add(id);
      game.record(0, game.modelId);
      game.record(1, "strategic");
      expect(report()).toEqual({ completed: i, target: 100, diagnostic: true, blinded: true });
      game.finish(game.modelId === frozen ? "win" : "draw");
      game.finish("loss");
      expect(start(id)).toBeUndefined();
    }
    expect(start("extra")).toBeUndefined();
    expect(localStorage.getItem(humanKey)).toBe(humanBefore);
    const result = report();
    if (!result || result.blinded) throw new Error("Expected complete diagnostic");
    expect(result.completed).toBe(100);
    expect(new Set(result.assignments.map(game => game.matchId))).toEqual(seen);
    expect(result.frozen).toMatchObject({
      modelId: frozen, games: 50, wins: 50, draws: 0, losses: 0,
      humanScore: 1, turns: 100, fallbackTurns: 50,
    });
    expect(result.challenger).toMatchObject({
      modelId: challenger, games: 50, wins: 0, draws: 50, losses: 0,
      humanScore: 0.5, turns: 100, fallbackTurns: 50,
    });
    expect(result.humanScoreDelta).toBe(-0.5);
    expect(result.frozen.humanScore95[0]).toBeLessThan(1);
    expect(result.frozen.humanScore95[1]).toBe(1);
    expect(result.delta95[0]).toBeCloseTo(-0.5 - Math.sqrt(Math.log(40) / 50));
    expect(result.delta95[1]).toBeCloseTo(-0.5 + Math.sqrt(Math.log(40) / 50));
  });

  it("leaves malformed, incompatible and cross-mode ledgers untouched", () => {
    const first = start("one")!;
    first.record(0, first.modelId);
    first.finish("loss");
    start("two");
    const ledger = read();
    expect(beginTrial("three", frozen, "new-challenger", true)).toBeUndefined();
    expect(trialReport(challenger, frozen, true)).toBeUndefined();
    const [game, active] = ledger.games;
    const invalid = [
      "{", "null", "{}",
      ...[
        { v: 2 }, { generation: 1 }, { diagnostic: false }, { retired: ["one"] },
        { schedule: Array(100).fill(1) }, { schedule: ledger.schedule.slice(1) },
        { games: [game, { ...active, matchId: "one" }] },
        { games: [{ ...game, modelId: "other" }] },
        { games: [{ ...game, result: "victory" }] },
        { games: [{ ...game, turns: [] }] },
        { games: [{ ...game, turns: ["unknown"] }] },
        { games: [{ ...game, result: null }, active] },
      ].map(patch => JSON.stringify({ ...ledger, ...patch })),
    ];
    for (const raw of invalid) {
      localStorage.setItem(diagnosticKey, raw);
      expect(start("three")).toBeUndefined();
      expect(report()).toBeUndefined();
      expect(resume("two")).toBe(false);
      expect(localStorage.getItem(diagnosticKey)).toBe(raw);
    }
  });

  it("closes on storage errors without counting unrecorded turns", () => {
    expect(start("")).toBeUndefined();
    expect(beginTrial("fake", frozen, frozen, true)).toBeUndefined();
    expect(beginTrial("fake", frozen, "strategic", true)).toBeUndefined();
    const write = vi.spyOn(Storage.prototype, "setItem");
    write.mockImplementationOnce(() => { throw new Error("quota"); });
    expect(start("one")).toBeUndefined();
    const game = start("two")!;
    game.record(0, game.modelId);
    write.mockImplementationOnce(() => { throw new Error("quota"); });
    game.record(1, "strategic");
    game.finish("loss");
    expect(report()?.completed).toBe(0);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("denied"); });
    expect(start("three")).toBeUndefined();
    expect(report()).toBeUndefined();
  });
});
