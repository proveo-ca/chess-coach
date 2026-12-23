// SPEC: _spec/ladder-runtime.puml, _spec/ml-three-way-ladder.puml
import { expect, test } from "bun:test";
import type { ScFenSnapshot } from "@chess-coach/starchess-core/engine";
import { openGame, seedGame } from "../../contracts/src/game-session";
import type { LadderSideDriver } from "../src/ladder/drivers";
import { EXPERIMENT_OPENING_VERSION, openingForSeed } from "../src/ladder/openings";
import { deterministicCore } from "../src/ladder/record";
import type { LadderGameRecord, LadderReplayStep, LadderRunnerConfig } from "../src/ladder/runner";
import { runLadderGame, runSchedule } from "../src/ladder/runner";
import { schedule } from "../src/ladder/schedule";
import type { PairedUnit } from "../src/ladder/schedule";
import { naiveDriver, strategicDriver } from "../src/ladder/strategic-script";

const oneUnit = (a: string, b: string, seedIndex = 0): PairedUnit => {
  const [x, y] = [a, b].sort();
  return {
    unitId: `ladder:u:0:${x}|${y}:s${seedIndex}`,
    a: x!,
    b: y!,
    seed: { seedIndex, split: "train" },
    games: [{ colourOfA: "w" }, { colourOfA: "b" }],
  };
};

const passDriver = (scriptId: string): LadderSideDriver => ({
  kind: "snapshot",
  scriptId,
  plan: () => ({ actions: [] }),
});

/**
 * THE arbiter regression: both seats must plan against the identical,
 * queue-empty parent snapshot. The legacy `runMatch` mutates the snapshot
 * between seats (White's queue leaks into Black's planning view); this test
 * fails if the ladder ever regresses to that shape.
 */
test("both seats plan from the identical empty-queue parent each window", async () => {
  const seen: { w: ScFenSnapshot[]; b: ScFenSnapshot[] } = { w: [], b: [] };
  const capture = (scriptId: string): LadderSideDriver => ({
    kind: "snapshot",
    scriptId,
    plan(snapshot, ctx) {
      seen[ctx.side].push(snapshot);
      return { actions: [] };
    },
  });
  const config: LadderRunnerConfig = {
    scripts: { "capture-a": capture("capture-a"), "capture-b": capture("capture-b") },
    maxWindows: 2,
  };
  const record = await runLadderGame(oneUnit("capture-a", "capture-b"), 0, config);
  expect(seen.w).toHaveLength(2);
  expect(seen.b).toHaveLength(2);
  for (const [index, snapshot] of seen.w.entries()) {
    expect(snapshot).toEqual(seen.b[index]);
    expect(snapshot.queue?.actions ?? []).toHaveLength(0);
    expect(seen.b[index]!.queue?.actions ?? []).toHaveLength(0);
  }
  expect(record.status).toBe("aborted");
  expect(record.abort?.reason).toBe("progress-cap");
  expect(record.windows).toBe(2);
  expect(record.outcome).toBeNull();
});

test("an experimental opening feeds the identical parent to both colors and only the opted-in driver's observation", async () => {
  const opening = openingForSeed(7);
  const expected = openGame(opening.session).session;
  const receipt = new Map<string, Set<"w" | "b">>();
  const capture = (scriptId: string, recipientObservation?: true): LadderSideDriver => ({
    kind: "snapshot",
    scriptId,
    recipientObservation,
    plan(snapshot, ctx) {
      expect(snapshot).toEqual(expected.snapshot);
      expect(ctx.observationJson).toBe(recipientObservation
        ? JSON.stringify(expected.recipients[ctx.side].observation)
        : undefined);
      const colors = receipt.get(scriptId) ?? new Set();
      colors.add(ctx.side);
      receipt.set(scriptId, colors);
      return { actions: [] };
    },
  });
  const unit = oneUnit("plain", "with-observation", 404);
  const records = await runSchedule({ version: "chess-coach.ladder-schedule.v1", units: [unit] }, {
    scripts: { plain: capture("plain"), "with-observation": capture("with-observation", true) },
    maxWindows: 1,
    openingSource: {
      version: EXPERIMENT_OPENING_VERSION,
      load(seedIndex) {
        expect(seedIndex).toBe(404);
        return opening;
      },
    },
  });
  expect(receipt.get("plain")).toEqual(new Set(["w", "b"]));
  expect(receipt.get("with-observation")).toEqual(new Set(["w", "b"]));
  expect(records.map((record) => record.openingVersion)).toEqual([EXPERIMENT_OPENING_VERSION, EXPERIMENT_OPENING_VERSION]);
  expect(records.map((record) => record.prologueWindows)).toEqual([opening.prologueWindows, opening.prologueWindows]);
});

test("naive vs naive finishes with a real outcome and no probe decisions", async () => {
  const config: LadderRunnerConfig = { scripts: { "adjutant-naive": naiveDriver } };
  const record = await runLadderGame(oneUnit("adjutant-naive", "adjutant-naive"), 0, config);
  expect(record.status).toBe("finished");
  expect(record.outcome).not.toBeNull();
  expect(record.windows).toBeGreaterThan(0);
  expect(record.decisions).toEqual([]);
  expect(record.perSide.w.scoreCalls).toBe(0);
  expect(record.perSide.b.scoreCalls).toBe(0);
  expect(record.provenance.scorerKind).toBe("none");
});

test("naive vs strategic reruns are equal outside wall-clock timings", async () => {
  const config: LadderRunnerConfig = {
    scripts: { "adjutant-naive": naiveDriver, "adjutant-strategic": strategicDriver },
  };
  const unit = oneUnit("adjutant-naive", "adjutant-strategic");
  const first: LadderGameRecord = await runLadderGame(unit, 1, config);
  const second: LadderGameRecord = await runLadderGame(unit, 1, config);
  expect(deterministicCore(second)).toEqual(deterministicCore(first));
  expect(first.status).toBe("finished");
});

test("an illegal plan aborts as an admission rejection, never a draw", async () => {
  const illegal: LadderSideDriver = {
    kind: "snapshot",
    scriptId: "a-illegal",
    plan: (_snapshot, ctx) => ({
      actions: [
        { kind: "classical", timing: "C", color: ctx.side, from: "e2", to: "e3" },
        { kind: "classical", timing: "C", color: ctx.side, from: "e2", to: "e4" },
      ],
    }),
  };
  const config: LadderRunnerConfig = {
    scripts: { "a-illegal": illegal, "b-pass": passDriver("b-pass") },
  };
  const record = await runLadderGame(oneUnit("a-illegal", "b-pass"), 0, config);
  expect(record.status).toBe("aborted");
  expect(record.abort).toMatchObject({ side: "w", reason: "admission", window: 0 });
  expect(record.abort?.code).toBe("SC_QUEUE_SHAPE");
  expect(record.outcome).toBeNull();
  expect(record.perSide.w.rejections).toBe(1);
});

test("always-pass drivers settle into the turn-45 HP draw", async () => {
  const config: LadderRunnerConfig = {
    scripts: { "pass-a": passDriver("pass-a"), "pass-b": passDriver("pass-b") },
  };
  const record = await runLadderGame(oneUnit("pass-a", "pass-b"), 0, config);
  expect(record.status).toBe("finished");
  expect(record.outcome).toEqual({ winner: null, draw: true });
  expect(record.turns).toBe(45);
  expect(record.windows).toBe(45);
});

test("replay steps detach rated snapshots and resolution payloads from the game", async () => {
  const opening = openingForSeed(7);
  const unit = oneUnit("pass-a", "pass-b", 7);
  const config: LadderRunnerConfig = {
    scripts: { "pass-a": passDriver("pass-a"), "pass-b": passDriver("pass-b") },
  };
  const baseline = await runLadderGame(unit, 0, config);
  const steps: LadderReplayStep[] = [];
  const captured = await runLadderGame(unit, 0, {
    ...config,
    onReplayStep(step) {
      steps.push(structuredClone(step));
      step.snapshot.ccLives.w = 0;
      if (step.kind !== "start") step.result.next.ccLives.b = 0;
    },
  });

  expect(deterministicCore(captured)).toEqual(deterministicCore(baseline));
  expect(captured.status).toBe("finished");
  expect(steps[0]).toEqual({
    kind: "start",
    gameId: captured.recordId,
    snapshot: opening.session.snapshot,
    historyTailDigest: opening.session.history.at(-1) ?? null,
  });
  expect(steps.map((step) => step.kind)).toEqual([
    "start",
    ...Array.from({ length: captured.windows }, () => ["opened", "settled"] as const).flat(),
  ]);
  expect(steps.every((step) => step.gameId === captured.recordId)).toBe(true);
  expect(steps.every((step) => Boolean(step.historyTailDigest))).toBe(true);
  expect(new Set(steps.map((step) => step.historyTailDigest)).size).toBe(steps.length);
  expect(captured.integrity.historyCount).toBe(opening.session.history.length + steps.length - 1);
  expect(steps.at(-1)?.historyTailDigest).toBe(captured.integrity.historyTailDigest);
  expect(steps.at(-1)?.snapshot.turn).toBe(captured.turns);
});

test("replay capture includes a winning turn-open shot", async () => {
  const opening = openingForSeed(0);
  const session = seedGame({
    ...opening.session.snapshot,
    placement: "4k3/4R3/8/8/8/8/8/4K3",
    ccLives: { w: 3, b: 1 },
  }, opening.session.bank);
  const steps: LadderReplayStep[] = [];
  const record = await runLadderGame(oneUnit("pass-a", "pass-b"), 0, {
    scripts: { "pass-a": passDriver("pass-a"), "pass-b": passDriver("pass-b") },
    openingSource: { version: EXPERIMENT_OPENING_VERSION, load: () => ({ ...opening, session }) },
    onReplayStep: (step) => { steps.push(step); },
  });

  expect(steps.map((step) => step.kind)).toEqual(["start", "opened"]);
  expect(steps[0]?.historyTailDigest).toBeNull();
  expect(steps[1]).toMatchObject({ kind: "opened", result: { changed: true, asResolve: { events: expect.any(Array) } } });
  expect(steps[1]?.snapshot.ccLives.b).toBe(0);
  expect(steps[1]?.historyTailDigest).toBe(record.integrity.historyTailDigest);
  expect(record.status).toBe("finished");
  expect(record.outcome).toEqual({ winner: "w", draw: false });
  expect(record.windows).toBe(0);
});

test("a replay capture failure rejects the game call", async () => {
  const failure = new Error("Replay capture failed");
  const game = runLadderGame(oneUnit("pass-a", "pass-b"), 0, {
    scripts: { "pass-a": passDriver("pass-a"), "pass-b": passDriver("pass-b") },
    onReplayStep(step) {
      if (step.kind === "settled") throw failure;
    },
  });
  await expect(game).rejects.toBe(failure);
});

test("strategic memories are folded between windows", async () => {
  const kvsSeen: unknown[] = [];
  const spy: LadderSideDriver = {
    kind: "snapshot",
    scriptId: "z-spy",
    plan(_snapshot, ctx) {
      kvsSeen.push(ctx.kvs);
      return { actions: [] };
    },
  };
  const config: LadderRunnerConfig = {
    scripts: { "adjutant-naive": naiveDriver, "z-spy": spy },
    maxWindows: 4,
  };
  const record = await runLadderGame(oneUnit("adjutant-naive", "z-spy"), 1, config);
  expect(kvsSeen).toHaveLength(4);
  // Each settle produces fresh folded state — the seat never sees stale memory.
  expect(kvsSeen[1]).not.toBe(kvsSeen[0]);
  expect(kvsSeen[3]).not.toBe(kvsSeen[0]);
  expect(record.status).toBe("aborted");
  expect(record.abort?.reason).toBe("progress-cap");
});

test("runSchedule plays both colour halves of every unit", async () => {
  const scripts = {
    "pass-a": passDriver("pass-a"),
    "pass-b": passDriver("pass-b"),
  };
  const plan = schedule(["pass-a", "pass-b"], {
    games: 1,
    seeds: [{ seedIndex: 0, split: "train" }],
  });
  const config: LadderRunnerConfig = { scripts, maxWindows: 1 };
  const records = await runSchedule(plan, config);
  expect(records).toHaveLength(2);
  expect(records.map((record) => record.colourOfA)).toEqual(["w", "b"]);
  expect(records[0]!.recordId).toBe(`${records[0]!.unitId}:w`);
  expect(records[1]!.recordId).toBe(`${records[1]!.unitId}:b`);
  expect(records.map((record) => record.seedIndex)).toEqual([0, 0]);
  expect(records.every((record) => record.abort?.reason === "progress-cap")).toBe(true);
});

test("unknown script ids fail as config errors", async () => {
  const plan = schedule(["pass-a", "pass-b"], {
    games: 1,
    seeds: [{ seedIndex: 0, split: "train" }],
  });
  const config: LadderRunnerConfig = { scripts: { "pass-a": passDriver("pass-a") } };
  await expect(runSchedule(plan, config)).rejects.toThrow("SCRIPT");
});
