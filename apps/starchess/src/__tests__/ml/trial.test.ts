// SPEC: _spec/ml-blind-trial.puml, _spec/ml-cc-tracking.puml
import { MAX_GAME_TURNS } from "@chess-coach/starchess-core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createMatchStateFromScfen, matchReducer } from "~/app/matchReducer";
import { STAR_STARTING_SCFEN } from "~/app/seeds";
import { createMlOpponent } from "~/ml/opponent";
import { beginTrial, canResumeTrial, trialReport } from "~/ml/trial";
import type { MlWorkerReply } from "~/types/mlOpponent";

const frozen = "test-frozen";
const challenger = "test-challenger";
const diagnosticKey = "starchess_ml_trial_diagnostic_v1";
const webllmKey = "starchess_ml_trial_diagnostic_webllm_v1";
const humanKey = "starchess_ml_trial_v1";
const humanGpuKey = "starchess_ml_trial_webllm_v1";
const start = (matchId: string) => beginTrial(matchId, frozen, challenger, true);
const resume = (matchId: string) => canResumeTrial(matchId, frozen, challenger, true);
const report = () => trialReport(frozen, challenger, true);
const read = () => JSON.parse(localStorage.getItem(diagnosticKey)!);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  localStorage.removeItem(diagnosticKey);
  localStorage.removeItem(webllmKey);
  localStorage.removeItem(humanGpuKey);
});

it("isolates the 50/50 human WebLLM ledger and keeps identities hidden through game 99", () => {
  vi.stubEnv("MODE", "trial");
  vi.stubEnv("VITE_STARC_WEBGPU", "1");
  const old = localStorage.getItem(humanKey);
  const other = localStorage.getItem(webllmKey);
  const missing = beginTrial("no-device", frozen, challenger)!;
  missing.record(0, "strategic", { backend: "strategic", fallback: "unavailable", elapsedMs: 7 });
  missing.finish("win");
  const partial = beginTrial("device-lost", frozen, challenger)!;
  expect(partial.modelId).toBe(missing.modelId);
  partial.record(0, partial.modelId, { backend: "webllm", elapsedMs: 3, fallback: null });
  partial.record(1, "strategic", { backend: "strategic", fallback: "rejected", elapsedMs: 23 });
  partial.finish("loss");
  const unmeasured = beginTrial("no-samples", frozen, challenger)!;
  unmeasured.record(0, unmeasured.modelId);
  unmeasured.finish("draw");
  expect(JSON.parse(localStorage.getItem(humanGpuKey)!).retired).toEqual(["no-device", "device-lost", "no-samples"]);
  for (let n = 0; n < 100; n++) {
    const id = "sample-" + n;
    expect(trialReport(frozen, challenger)).toEqual({ completed: n, target: 100, diagnostic: false, blinded: true });
    const assignment = beginTrial(id, frozen, challenger)!;
    expect(assignment.backend).toBe("webllm");
    const resumed = beginTrial(id, frozen, challenger)!;
    expect(assignment.modelId).toBe(resumed.modelId);
    resumed.record(0, resumed.modelId, { backend: "webllm", elapsedMs: 12, fallback: null });
    resumed.finish("draw");
  }
  expect(trialReport(frozen, challenger)).toMatchObject({
    blinded: false, diagnostic: false, completed: 100,
    frozen: { games: 50, telemetry: { webllm: 50 } },
    challenger: { games: 50, telemetry: { webllm: 50 } },
  });
  expect(localStorage.getItem(humanGpuKey)).not.toBeNull();
  expect(localStorage.getItem(humanKey)).toBe(old);
  expect(localStorage.getItem(webllmKey)).toBe(other);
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
      { matchId: "one", modelId: first.modelId, plannerRevision: "ml-cc-v1", result: "draw", turns: [first.modelId, "strategic"] },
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
      game.record(0, game.modelId, { backend: "cpu", elapsedMs: 100, fallback: null });
      game.record(1, "strategic", { backend: "strategic", elapsedMs: 501, fallback: "timeout" });
      expect(report()).toEqual({ completed: i, target: 100, diagnostic: true, blinded: true });
      game.finish(game.modelId === frozen ? "win" : "draw");
      game.finish("loss");
      expect(start(id)).toBeUndefined();
    }
    expect(start("extra")).toBeUndefined();
    expect(localStorage.getItem(humanKey)).toBe(humanBefore);
    const result = report();
    if (!result || result.blinded || "groups" in result) throw new Error("Expected complete single-revision diagnostic");
    expect(result.completed).toBe(100);
    expect(new Set(result.assignments.map(game => game.matchId))).toEqual(seen);
    expect(result.frozen).toMatchObject({
      modelId: frozen, games: 50, wins: 50, draws: 0, losses: 0,
      humanScore: 1, turns: 100, fallbackTurns: 50,
      telemetry: { cpu: 50, webllm: 0, unmeasured: 0, planningMs: { p50: 100, p95: 100, max: 100 },
        fallbackReasons: { timeout: 50 } },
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

  it("preserves prior games and slots and only separates planner revisions after game 100", () => {
    const prior = start("prior")!;
    prior.record(0, prior.modelId);
    prior.finish("win");
    const pending = start("pending")!;
    pending.record(0, pending.modelId);
    const old = read();
    for (const game of old.games) delete game.plannerRevision;
    localStorage.setItem(diagnosticKey, JSON.stringify(old));
    const continued = start("pending")!;
    expect(continued.modelId).toBe(pending.modelId);
    continued.record(0, pending.modelId);
    expect(read().games).toEqual(old.games);
    continued.record(1, pending.modelId);
    continued.finish("draw");
    expect(read().games[1].plannerRevision).toBe("mixed");
    for (let i = 2; i < 100; i++) {
      const game = start("current-" + i)!;
      game.record(0, game.modelId);
      expect(report()).toEqual({ completed: i, target: 100, diagnostic: true, blinded: true });
      game.finish("loss");
    }
    expect(read().games[0]).toEqual(old.games[0]);
    expect(read().schedule).toEqual(old.schedule);
    const result = report();
    expect(result).not.toHaveProperty("humanScoreDelta");
    expect(result).not.toHaveProperty("delta95");
    expect(result).toMatchObject({
      completed: 100, blinded: false, groups: [
        { revision: "legacy", arms: [{ games: 1, wins: 1, humanScore: 1 }] },
        { revision: "mixed", arms: [{ games: 1, draws: 1, humanScore: 0.5 }] },
        { revision: "ml-cc-v1", arms: [{ humanScore: 0 }, { humanScore: 0 }] },
      ],
    });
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
        { games: [{ ...game, plannerRevision: "unknown" }] },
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

describe("blinded planning telemetry", () => {
  function harness(assigned = true) {
    const trial = assigned ? start("one") : undefined;
    let time = 0;
    const worker: Pick<Worker, "onmessage" | "onmessageerror" | "onerror" | "postMessage" | "terminate"> = {
      onmessage: null, onmessageerror: null, onerror: null, postMessage: vi.fn(), terminate: vi.fn(),
    };
    const opponent = createMlOpponent({
      side: "b", matchId: "one", trial, startWorker: () => worker, now: () => time, delay: () => () => {},
    });
    const state = matchReducer(createMatchStateFromScfen(STAR_STARTING_SCFEN), { type: "TURN_OPEN" });
    const reply = (data: MlWorkerReply) => worker.onmessage?.call(worker as Worker, new MessageEvent("message", { data }));
    opponent.open(state);
    time = 40;
    reply({ kind: "ready" });
    return {
      trial: trial!, reply, setTime: (ms: number) => { time = ms; },
      stage: () => opponent.stage(state)!,
    };
  }

  it("leaves all trial ledgers untouched during ordinary play", () => {
    const write = vi.spyOn(Storage.prototype, "setItem");
    const { reply, stage } = harness(false);
    reply({ kind: "plan", requestId: 1, actions: [] });
    stage().committed();
    expect(write).not.toHaveBeenCalled();
  });

  it("measures worker round trips without startup and human wait, then persists only after commit", () => {
    const { trial, reply, setTime, stage } = harness();
    setTime(61.2);
    reply({ kind: "plan", requestId: 1, modelId: trial.modelId, backend: "cpu", actions: [] });
    setTime(4_000);
    const plan = stage();
    expect(read().games[0].telemetry).toBeUndefined();
    plan.committed();
    plan.committed();
    const reloaded = start("one")!;
    reloaded.record(0, reloaded.modelId, { backend: "cpu", elapsedMs: 50, fallback: null });
    expect(read().games[0].telemetry).toEqual([{ backend: "cpu", elapsedMs: 21.2, fallback: null }]);
    expect(report()).toEqual({ completed: 0, target: 100, diagnostic: true, blinded: true });
  });

  it("isolates a WebLLM match from CPU and human games across reloads", () => {
    const humanBefore = localStorage.getItem(humanKey);
    start("cpu");
    const cpuBefore = localStorage.getItem(diagnosticKey);
    vi.stubEnv("VITE_STARC_WEBGPU", "1");
    expect(resume("cpu")).toBe(false);
    const { trial, reply, setTime, stage } = harness();
    setTime(140);
    reply({ kind: "plan", requestId: 1, modelId: trial.modelId, backend: "webllm", actions: [] });
    stage().committed();
    expect(resume("one")).toBe(true);
    expect(JSON.parse(localStorage.getItem(webllmKey)!).games[0].telemetry)
      .toEqual([{ backend: "webllm", elapsedMs: 100, fallback: null }]);
    expect(localStorage.getItem(diagnosticKey)).toBe(cpuBefore);
    expect(localStorage.getItem(humanKey)).toBe(humanBefore);
    vi.stubEnv("VITE_STARC_WEBGPU", "0");
    expect(resume("one")).toBe(false);
    expect(resume("cpu")).toBe(true);
  });

  it.each([
    ["backend-mismatch", 11, "webllm"],
    ["timeout", 501, "cpu"],
    ["rejected", 27, "cpu"],
    ["pending", 47, "cpu"],
  ] as const)("identifies %s without recording an ML decision", (fallback, elapsedMs, backend) => {
    const { trial, reply, setTime, stage } = harness();
    setTime(40 + elapsedMs);
    if (fallback === "rejected") reply({ kind: "rejected", requestId: 1 });
    else if (fallback !== "pending") {
      reply({ kind: "plan", requestId: 1, modelId: trial.modelId, backend, actions: [] });
    }
    stage().committed();
    expect(read().games[0]).toMatchObject({
      turns: ["strategic"], telemetry: [{ backend: "strategic", elapsedMs, fallback }],
    });
  });

  it("preserves v1 turns without inventing timings and rejects incompatible telemetry", () => {
    const old = start("one")!;
    old.record(0, old.modelId);
    const v1 = read();
    delete v1.backend;
    localStorage.setItem(diagnosticKey, JSON.stringify(v1));
    const game = start("one")!;
    const sample = { backend: "cpu", elapsedMs: 10, fallback: null } as const;
    game.record(1, game.modelId, sample);
    const stored = read();
    expect(stored.games[0].telemetry).toEqual([null, sample]);
    for (const invalid of [[sample], [null, { ...sample, backend: "webllm" }],
      [null, { ...sample, elapsedMs: -1 }], [null, { ...sample, fallback: "timeout" }]]) {
      stored.games[0].telemetry = invalid;
      const raw = JSON.stringify(stored);
      localStorage.setItem(diagnosticKey, raw);
      expect(start("one")).toBeUndefined();
      expect(localStorage.getItem(diagnosticKey)).toBe(raw);
    }
  });
});
