// SPEC: _spec/ladder-runtime.puml
import { expect, test } from "bun:test";
import {
  seedAttackerMemory,
  seedCcIntelForOpening,
  seedKvsForOpening,
  seedRunnerMemory,
} from "@chess-coach/starchess-core";
import { initializeGame, openGame } from "../../contracts/src/game-session";
import { enumerateCandidates } from "@chess-coach/policy";
import { familyKey, planKey } from "../src/ladder/coverage";
import type { LadderSideDriver } from "../src/ladder/drivers";
import { hashScorer, mlScript, portFromScorerFn } from "../src/ladder/ml-script";
import type { LadderRunnerConfig } from "../src/ladder/runner";
import { runLadderGame } from "../src/ladder/runner";
import type { LadderGameRecord } from "../src/ladder/runner";
import { deterministicCore } from "../src/ladder/record";
import type { PairedUnit } from "../src/ladder/schedule";
import { strategicDriver } from "../src/ladder/strategic-script";

const MODEL_ID = "0".repeat(64);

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

/** Canonical opening observation for the white seat. */
const canonicalObservation = async (): Promise<{
  observationJson: string;
  opened: ReturnType<typeof openGame>;
}> => {
  const opened = openGame(initializeGame());
  return { observationJson: JSON.stringify(opened.session.recipients.w.observation), opened };
};

/** Zero-resource observation: enumeration collapses to a small, fast fixture. */
const zeroResourceObservation = (): string => {
  const opened = openGame(initializeGame());
  const observation = structuredClone(opened.session.recipients.w.observation);
  Reflect.set(observation.own, "minerals", 0);
  Reflect.set(observation.own, "gas", 0);
  return JSON.stringify(observation);
};

test("a pass-picking scorer keeps the game legal and records latency counters", async () => {
  const port = portFromScorerFn((request) =>
    Array.from({ length: request.rows }, (_, index) => (index === 0 ? 1 : -1)),
  );
  const config: LadderRunnerConfig = {
    scripts: { "a-ml": mlScript("a-ml", { port, modelId: MODEL_ID }), "b-pass": passDriver("b-pass") },
    maxWindows: 2,
    mlBudgetMs: 10_000,
    provenance: { modelId: MODEL_ID, scorerKind: "synthetic" },
  };
  const record = await runLadderGame(oneUnit("a-ml", "b-pass"), 0, config);
  expect(record.status).toBe("aborted");
  expect(record.abort?.reason).toBe("progress-cap");
  expect(record.perSide.w.rejections).toBe(0);
  expect(record.perSide.w.scoreCalls).toBe(2);
  expect(record.timings.w.scoreCalls).toBe(2);
  expect(record.timings.w.meanScoreMs).toBeGreaterThanOrEqual(0);
  expect(record.timings.w.maxScoreMs).toBeGreaterThanOrEqual(record.timings.w.meanScoreMs);
  expect(record.provenance.modelId).toBe(MODEL_ID);
  expect(record.provenance.scorerKind).toBe("synthetic");
}, 30_000);

test("a row-favoring scorer selects exactly that candidate via argmax", async () => {
  const observationJson = zeroResourceObservation();
  const candidates = enumerateCandidates(observationJson).candidates;
  expect(candidates.length).toBeGreaterThan(7);
  const target = candidates[7]!;
  const port = portFromScorerFn((request) =>
    Array.from({ length: request.rows }, (_, index) => (index === 7 ? 1 : -1)),
  );
  const driver = mlScript("a-ml", { port, modelId: MODEL_ID });
  const plan = await driver.plan({
    side: "w",
    observationJson,
    budgetMs: 10_000,
    clockNs: () => 0n,
    rng: () => 0.5,
  });
  expect(planKey(plan.actions)).toBe(planKey(target.actions));
}, 30_000);

test("measured gap pin: the strategic opening plan is beyond the 512-candidate cut", async () => {
  const { observationJson, opened } = await canonicalObservation();
  const enumerated = enumerateCandidates(observationJson);
  const keys = enumerated.candidates.map((candidate) => planKey(candidate.actions));
  if (strategicDriver.kind !== "snapshot") throw new Error("fixture: teacher driver kind");
  const teacher = await strategicDriver.plan(structuredClone(opened.session.snapshot), {
    side: "w",
    storedFor: opened.session.bank.w,
    bank: opened.session.bank,
    kvs: seedKvsForOpening(opened.session.snapshot).perSide.w,
    ccIntel: seedCcIntelForOpening().perSide.w,
    runnerMemory: seedRunnerMemory().perSide.w,
    attackerMemory: seedAttackerMemory().perSide.w,
    movetimeMs: 0,
    rng: () => 0.5,
  });
  const teacherKey = planKey(teacher.actions);
  const teacherFamily = familyKey(teacher.actions);
  // Receipt artifacts/ladder/debug-canonical-coverage.stdout pins this state:
  // capacity stop, exact plan absent, family covered by 101 alternatives.
  expect(enumerated.stopReason).toBe("capacity");
  expect(keys.indexOf(teacherKey)).toBe(-1);
  const familyMatches = enumerated.candidates.filter(
    (candidate) => familyKey(candidate.actions) === teacherFamily,
  );
  expect(familyMatches.length).toBeGreaterThan(0);
}, 30_000);

test("the runner counts explicit driver fallbacks without aborting", async () => {
  const fallbackDriver: LadderSideDriver = {
    kind: "recipient",
    scriptId: "a-fb",
    plan: () => ({ actions: [], fallback: true }),
  };
  const config: LadderRunnerConfig = {
    scripts: { "a-fb": fallbackDriver, "b-pass": passDriver("b-pass") },
    maxWindows: 2,
  };
  const record = await runLadderGame(oneUnit("a-fb", "b-pass"), 0, config);
  expect(record.status).toBe("aborted");
  expect(record.abort?.reason).toBe("progress-cap");
  expect(record.usedFallback).toBe(true);
  expect(record.perSide.w.fallbacks).toBe(2);
  expect(record.perSide.w.timeouts).toBe(0);
});

test("an adapter timeout with fallback disabled aborts the game honestly", async () => {
  const port = portFromScorerFn((request) => Array.from({ length: request.rows }, () => 0), {
    delayMs: 5_000,
  });
  const config: LadderRunnerConfig = {
    scripts: { "a-ml": mlScript("a-ml", { port, modelId: MODEL_ID }), "b-pass": passDriver("b-pass") },
    maxWindows: 5,
    mlBudgetMs: 200,
  };
  const record = await runLadderGame(oneUnit("a-ml", "b-pass"), 0, config);
  expect(record.status).toBe("aborted");
  expect(record.abort).toMatchObject({ side: "w", reason: "timeout", window: 0 });
  expect(record.perSide.w.timeouts).toBe(1);
  expect(record.outcome).toBeNull();
}, 15_000);

test("an adapter timeout with pass fallback answers with a counted fallback plan", async () => {
  const observationJson = zeroResourceObservation();
  const port = portFromScorerFn((request) => Array.from({ length: request.rows }, () => 0), {
    delayMs: 5_000,
  });
  const driver = mlScript("a-ml", { port, modelId: MODEL_ID, fallback: "pass" });
  const plan = await driver.plan({
    side: "w",
    observationJson,
    budgetMs: 2_000,
    clockNs: () => 0n,
    rng: () => 0.5,
  });
  expect(plan.fallback).toBe(true);
  expect(plan.actions).toEqual([]);
}, 15_000);

test("a throwing port aborts the game as a crash", async () => {
  const port: { score(_requestJson: string): Promise<{ json: string; receivedNs: bigint }> } = {
    async score() {
      throw new Error("boom");
    },
  };
  const config: LadderRunnerConfig = {
    scripts: { "a-ml": mlScript("a-ml", { port, modelId: MODEL_ID }), "b-pass": passDriver("b-pass") },
    maxWindows: 2,
  };
  const record = await runLadderGame(oneUnit("a-ml", "b-pass"), 0, config);
  expect(record.status).toBe("aborted");
  expect(record.abort).toMatchObject({ side: "w", reason: "crash", window: 0 });
}, 15_000);

test("the recipient context carries exactly the observation boundary", async () => {
  const captured: unknown[] = [];
  const spy: LadderSideDriver = {
    kind: "recipient",
    scriptId: "z-spy",
    plan: (ctx) => {
      captured.push(ctx);
      return { actions: [] };
    },
  };
  const config: LadderRunnerConfig = { scripts: { "b-pass": passDriver("b-pass"), "z-spy": spy }, maxWindows: 1 };
  await runLadderGame(oneUnit("b-pass", "z-spy"), 0, config);
  expect(captured).toHaveLength(1);
  const ctx = captured[0] as Record<string, unknown>;
  expect(Object.keys(ctx).sort()).toEqual(["budgetMs", "clockNs", "observationJson", "rng", "side"]);
  const observation = JSON.parse(String(ctx.observationJson)) as Record<string, unknown>;
  expect(observation).not.toHaveProperty("placement");
  expect(observation).toHaveProperty("cells");
  expect(observation).toHaveProperty("own");
});

test("the hash scorer plays a deterministic window without crashes", async () => {
  const config: LadderRunnerConfig = {
    scripts: {
      "a-ml": mlScript("a-ml", { port: hashScorer(7), modelId: MODEL_ID }),
      "b-pass": passDriver("b-pass"),
    },
    maxWindows: 1,
  };
  const first: LadderGameRecord = await runLadderGame(oneUnit("a-ml", "b-pass"), 0, config);
  const second: LadderGameRecord = await runLadderGame(oneUnit("a-ml", "b-pass"), 0, config);
  expect(first.abort?.reason).toBe("progress-cap");
  expect(first.perSide.w.rejections).toBe(0);
  expect(deterministicCore(second)).toEqual(deterministicCore(first));
}, 30_000);

test("an injected teacher plan becomes the 513th row and argmax can choose it", async () => {
  const { observationJson, opened } = await canonicalObservation();
  const enumerated = enumerateCandidates(observationJson);
  if (strategicDriver.kind !== "snapshot") throw new Error("fixture: teacher driver kind");
  const teacher = await strategicDriver.plan(structuredClone(opened.session.snapshot), {
    side: "w",
    storedFor: opened.session.bank.w,
    bank: opened.session.bank,
    kvs: seedKvsForOpening(opened.session.snapshot).perSide.w,
    ccIntel: seedCcIntelForOpening().perSide.w,
    runnerMemory: seedRunnerMemory().perSide.w,
    attackerMemory: seedAttackerMemory().perSide.w,
    movetimeMs: 0,
    rng: () => 0.5,
  });
  // The measured gap pin: this plan is beyond the capacity cut.
  expect(enumerated.candidates.map((candidate) => planKey(candidate.actions))).not.toContain(planKey(teacher.actions));
  const captured: number[] = [];
  const port = portFromScorerFn((request) => {
    captured.push(request.rows);
    return Array.from({ length: request.rows }, (_, index) => (index === request.rows - 1 ? 1 : -1));
  });
  const driver = mlScript("a-ml", { port, modelId: MODEL_ID });
  const plan = await driver.plan({
    side: "w",
    observationJson,
    budgetMs: 10_000,
    clockNs: () => 0n,
    rng: () => 0.5,
    injectedActions: teacher.actions,
  });
  expect(plan.injectedCount).toBe(1);
  expect(captured).toEqual([513]);
  expect(planKey(plan.actions)).toBe(planKey(teacher.actions));
}, 30_000);

test("an injected plan already covered by the enumeration adds no row", async () => {
  const observationJson = zeroResourceObservation();
  const candidates = enumerateCandidates(observationJson).candidates;
  const covered = candidates[3]!.actions;
  const captured: number[] = [];
  const port = portFromScorerFn((request) => {
    captured.push(request.rows);
    return Array.from({ length: request.rows }, () => 0);
  });
  const driver = mlScript("a-ml", { port, modelId: MODEL_ID });
  const plan = await driver.plan({
    side: "w",
    observationJson,
    budgetMs: 10_000,
    clockNs: () => 0n,
    rng: () => 0.5,
    injectedActions: covered,
  });
  expect(plan.injectedCount).toBe(0);
  expect(captured).toEqual([candidates.length]);
}, 30_000);

test("the runner hoists the teacher probe, injects the seat and stamps the record", async () => {
  // Favoring the last row selects the injected teacher plan — the only case
  // where an extra row exists. Receipt artifacts/ladder/debug-injection-window0.stdout
  // pins this window: capacity-stopped enumeration (512), teacher plan absent,
  // agreement reached through the injected row.
  const port = portFromScorerFn((request) =>
    Array.from({ length: request.rows }, (_, index) => (index === request.rows - 1 ? 1 : -1)),
  );
  const config: LadderRunnerConfig = {
    scripts: { "a-ml": mlScript("a-ml", { port, modelId: MODEL_ID }), "b-pass": passDriver("b-pass") },
    maxWindows: 1,
    probeTeacherOn: ["a-ml"],
    injectTeacherOn: ["a-ml"],
  };
  const record = await runLadderGame(oneUnit("a-ml", "b-pass"), 0, config);
  expect(record.provenance.actionSet).toBe("enumerated+injected");
  const decision = record.decisions.find((entry) => entry.side === "w");
  expect(decision).toBeDefined();
  expect(decision!.enumeratedCount).toBe(512);
  expect(decision!.injectedCount).toBe(1);
  expect(decision!.teacherRank).toBeNull();
  expect(decision!.exactAgreement).toBe(true);
  expect(decision!.learnerKey).toBe(decision!.teacherKey);
  // The control run without injection stays enumerated-only.
  const control = await runLadderGame(oneUnit("a-ml", "b-pass"), 0, { ...config, injectTeacherOn: [] });
  expect(control.provenance.actionSet).toBe("enumerated");
  const controlDecision = control.decisions.find((entry) => entry.side === "w");
  expect(controlDecision!.injectedCount).toBe(0);
  expect(controlDecision!.exactAgreement).toBe(false);
}, 60_000);
