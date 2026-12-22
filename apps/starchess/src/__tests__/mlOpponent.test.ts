// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml, _spec/ml-direct-policy.puml
import { addScAction, type ScActionInput } from "@chess-coach/starchess-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMatchStore } from "~/app/MatchStoreContext";
import { createMatchStateFromScfen, matchReducer } from "~/app/matchReducer";
import { admitOpponentPlan, createMlOpponent } from "~/ml/opponent";
import { clearMatchSession, loadMatchSession, matchSessionFromState, saveMatchSession } from "~/store/matchSessionStore";
import type { MlWorkerReply, MlWorkerRequest } from "~/types/mlOpponent";

const OPENING = "SCFEN|4k3/4p3/8/8/8/8/4P3/4K3|0|33|P|G:11:11|B:3:3|Q:w:;b:";
const humanMove = { kind: "classical", timing: "C", color: "w", from: "e2", to: "e3" } as const;
const opponentMove = { kind: "classical", timing: "C", color: "b", from: "e7", to: "e6" } as const;
const deploy = { kind: "deploy", timing: "B", color: "b", from: "e8", to: "d7", unit: "n" } as const;

const seed = () => ({ ...createMatchStateFromScfen(OPENING), opponentPlanCounts: { ml: 0, strategic: 0 } });
const opened = () => matchReducer(seed(), { type: "TURN_OPEN" });

function harness() {
  type WorkerPort = Pick<Worker, "onmessage" | "onmessageerror" | "onerror" | "postMessage" | "terminate">;
  const requests: MlWorkerRequest[] = [];
  const makeWorker = (): WorkerPort => ({
    onmessage: null,
    onmessageerror: null,
    onerror: null,
    postMessage(message) { requests.push(message as MlWorkerRequest); },
    terminate: vi.fn(),
  });
  const worker = makeWorker();
  let port = worker;
  let starts = 0;
  const startWorker = vi.fn(() => {
    if (starts++) port = makeWorker();
    return port;
  });
  const reply = (data: MlWorkerReply) => port.onmessage?.call(port as Worker, new MessageEvent("message", { data }));
  const jobs: { delay: number; cancelled: boolean; run: () => void }[] = [];
  let time = 0;
  const opponent = createMlOpponent({
    side: "b",
    matchId: "sc-ml-test",
    startWorker,
    now: () => time,
    delay: (delay, run) => {
      const job = { delay, cancelled: false, run };
      jobs.push(job);
      return () => { job.cancelled = true; };
    },
  });
  const setTime = (value: number) => { time = value; };
  return { opponent, requests, reply, jobs, worker, setTime, startWorker };
}

describe("ML admission", () => {
  it("preserves the human queue, debits only the opponent, and applies normal gas admission", () => {
    const state = opened();
    state.liveSnapshot = addScAction({ snapshot: state.liveSnapshot, action: humanMove }).snapshot;
    const staged = admitOpponentPlan(state, "b", [deploy, opponentMove]);
    expect(staged?.liveSnapshot.queue?.actions).toEqual([
      { ...humanMove, seq: 0 }, { ...deploy, seq: 1 }, { ...opponentMove, seq: 2 },
    ]);
    expect(staged?.liveSnapshot.gas).toEqual({ w: 1, b: 0 });
    expect(staged?.economies).toEqual({ w: { stored: 3, deployed: 0 }, b: { stored: 0, deployed: 3 } });
    expect(staged?.planningMineralSpend).toEqual({ w: 0, b: 3 });
    expect(state.economies.b.stored).toBe(3);
  });

  it("rejects cross-seat, over-budget, and partly illegal plans without a debit", () => {
    const state = opened();
    const illegalMove: ScActionInput = { ...opponentMove, from: "h7", to: "h6" };
    expect(admitOpponentPlan(state, "b", [humanMove])).toBeNull();
    expect(admitOpponentPlan(state, "b", [{ ...deploy, unit: "q" }])).toBeNull();
    expect(admitOpponentPlan(state, "b", [deploy, illegalMove])).toBeNull();
    expect(state.liveSnapshot.queue?.actions).toEqual([]);
    expect(state.economies.b.stored).toBe(3);
  });
});

describe("direct ML opponent", () => {
  const modelId = "a".repeat(64);
  const plan = { kind: "plan", modelId, backend: "cpu", actions: [opponentMove] } as const;
  beforeEach(() => {
    vi.stubEnv("MODE", "direct");
    vi.stubEnv("VITE_STARC_DIRECT_ID", modelId);
  });
  afterEach(() => vi.unstubAllEnvs());

  function startDirect() {
    const worker = harness();
    const store = createMatchStore({ initial: seed(), autoArmTimer: false, planningOpponent: worker.opponent });
    store.ensureTurnOpenChecks();
    store.dispatch({ type: "QUEUE_ACTION", action: humanMove });
    return { store, ...worker };
  }

  it.each(["end", "timeout"] as const)("defers %s until the direct worker supplies a plan", reason => {
    const { store, requests, reply, opponent } = startDirect();
    store.submitTurn(reason);
    expect(store.shell().phase).toBe("planning");
    store.dispatch({ type: "APPLY_SNAPSHOT", snapshot: opened().liveSnapshot });
    expect(store.shell().liveSnapshot.queue?.actions).toEqual([{ ...humanMove, seq: 0 }]);
    expect(opponent.lastSource()).toBeUndefined();
    reply({ kind: "ready" });
    const { requestId, snapshot, context } = requests[0]!;
    expect(snapshot.queue?.actions).toEqual([]);
    expect(context).toEqual({ side: "b", bank: { w: 3, b: 3 } });
    reply({ ...plan, requestId, backend: reason === "end" ? "cpu" : "webllm" });
    expect(store.shell().phase).toBe("resolving");
    expect(store.shell().lastResolve?.queue).toEqual([{ ...humanMove, seq: 0 }, { ...opponentMove, seq: 1 }]);
    expect(opponent.lastSource()).toBe("ml");
    reply({ ...plan, requestId });
    expect(store.shell().opponentPlanCounts).toEqual({ ml: 1, strategic: 0 });
    store.cancelEffects();
  });

  it("accepts a deliberate STOP from the pinned model", () => {
    const { store, requests, reply } = startDirect();
    reply({ kind: "ready" });
    reply({ ...plan, requestId: requests[0]!.requestId, actions: [] });
    store.submitTurn();
    expect(store.shell().lastResolve?.queue).toEqual([{ ...humanMove, seq: 0 }]);
    expect(store.shell().opponentPlanCounts).toEqual({ ml: 1, strategic: 0 });
    store.cancelEffects();
  });

  it.each([
    { ...plan, modelId: "b".repeat(64) },
    { ...plan, backend: undefined },
    { ...plan, actions: [humanMove] },
    { ...plan, actions: [{ ...opponentMove, from: "h7", to: "h6" } as const] },
    { kind: "rejected" as const },
  ])("retries rejected direct output without submitting a pass %#", invalid => {
    const { store, requests, reply, startWorker, opponent } = startDirect();
    store.submitTurn();
    reply({ kind: "ready" });
    const first = requests[0]!.requestId;
    reply({ ...invalid, requestId: first });
    expect(startWorker).toHaveBeenCalledTimes(2);
    expect(opponent.ready()).toBe(false);
    reply({ kind: "ready" });
    const second = requests[1]!.requestId;
    expect(second).not.toBe(first);
    reply({ ...plan, requestId: first });
    expect(store.shell().phase).toBe("planning");
    expect(store.shell().opponentPlanCounts).toEqual({ ml: 0, strategic: 0 });
    reply({ ...plan, requestId: second });
    expect(store.shell().opponentPlanCounts).toEqual({ ml: 1, strategic: 0 });
    store.cancelEffects();
  });

  it("bounds retries after a timeout and resumes on the next End", () => {
    const { store, requests, reply, jobs, startWorker } = startDirect();
    store.submitTurn("timeout");
    reply({ kind: "ready" });
    jobs.find(job => !job.cancelled && job.delay === 500)!.run();
    reply({ kind: "unavailable" });
    expect(startWorker).toHaveBeenCalledTimes(2);
    expect(store.shell().phase).toBe("planning");
    expect(store.shell().opponentPlanCounts).toEqual({ ml: 0, strategic: 0 });
    store.submitTurn();
    expect(startWorker).toHaveBeenCalledTimes(3);
    reply({ kind: "ready" });
    reply({ ...plan, requestId: requests[1]!.requestId });
    expect(store.shell().opponentPlanCounts).toEqual({ ml: 1, strategic: 0 });
    store.cancelEffects();
  });

  it("drops the pending submit on reset", () => {
    const { store, requests, reply, worker } = startDirect();
    store.submitTurn();
    reply({ kind: "ready" });
    const previous = worker.onmessage!;
    store.cancelEffects();
    previous.call(worker as Worker, new MessageEvent("message", { data: { ...plan, requestId: requests[0]!.requestId } }));
    expect(store.shell().phase).toBe("planning");
    expect(store.shell().opponentPlanCounts).toEqual({ ml: 0, strategic: 0 });
  });
});

describe("ML worker lifecycle", () => {
  it("rejects a prior turn's reply while a new turn is opening", () => {
    const { opponent, requests, reply } = harness();
    const first = opened();
    opponent.open(first);
    reply({ kind: "ready" });
    const firstId = requests[0]!.requestId;

    const second = { ...first, liveSnapshot: { ...first.liveSnapshot, turn: 1 } };
    opponent.open(second);
    reply({ kind: "plan", requestId: firstId, actions: [deploy] });
    expect(opponent.ready()).toBe(false);
    expect(requests[1]?.snapshot.turn).toBe(1);
    reply({ kind: "plan", requestId: requests[1]!.requestId, actions: [opponentMove] });
    const turn = opponent.stage(second);
    expect(turn?.state.liveSnapshot.queue?.actions).toEqual([{ ...opponentMove, seq: 0 }]);
    turn?.committed();
    expect(opponent.lastSource()).toBe("ml");
  });

  it("replaces a legal-looking worker plan when the opening parent has changed", () => {
    const { opponent, requests, reply } = harness();
    const first = opened();
    opponent.open(first);
    reply({ kind: "ready" });
    reply({ kind: "plan", requestId: requests[0]!.requestId, actions: [] });
    const changed = { ...first, liveSnapshot: { ...first.liveSnapshot, ccLives: { w: 2, b: 3 } } };
    opponent.stage(changed)?.committed();
    expect(opponent.lastSource()).toBe("strategic");
  });

  it("retires the worker and uses Strategic when the reply misses its budget", () => {
    const { opponent, requests, reply, setTime, worker } = harness();
    const state = opened();
    opponent.open(state);
    reply({ kind: "ready" });
    setTime(1_000);
    reply({ kind: "plan", requestId: requests[0]!.requestId, actions: [deploy] });
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(opponent.ready()).toBe(false);
    opponent.stage(state)?.committed();
    expect(opponent.lastSource()).toBe("strategic");
  });

  it("starts a new worker for the next turn if an expired job outlives early End", () => {
    const { opponent, startWorker, requests, reply, jobs, worker } = harness();
    const first = opened();
    opponent.open(first);
    reply({ kind: "ready" });
    const early = opponent.stage(first)!;
    early.committed();
    expect(early.state.opponentPlanCounts).toEqual({ ml: 0, strategic: 1 });
    const second = {
      ...first,
      opponentPlanCounts: early.state.opponentPlanCounts!,
      liveSnapshot: { ...first.liveSnapshot, turn: 1 },
    };
    opponent.open(second);
    expect(requests).toHaveLength(1);
    jobs.find((job) => !job.cancelled && job.delay === 500)!.run();
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(startWorker).toHaveBeenCalledTimes(2);
    reply({ kind: "ready" });
    expect(requests[1]?.snapshot.turn).toBe(1);
    reply({ kind: "plan", requestId: requests[1]!.requestId, actions: [opponentMove] });
    const planned = opponent.stage(second)!;
    planned.committed();
    expect(planned.state.opponentPlanCounts).toEqual({ ml: 1, strategic: 1 });
    expect(opponent.lastSource()).toBe("ml");
  });

  it.each([
    { ...deploy, kind: ["deploy"] },
    { ...deploy, unit: ["n"] },
    { ...opponentMove, promotion: ["q"] },
  ])("rejects a worker action with a non-string field %#", (input) => {
    const { opponent, requests, reply } = harness();
    const first = opened();
    opponent.open(first);
    reply({ kind: "ready" });
    reply({ kind: "plan", requestId: requests[0]!.requestId, actions: [input as unknown as ScActionInput] });
    expect(opponent.ready()).toBe(false);
    opponent.stage(first)?.committed();
    expect(opponent.lastSource()).toBe("strategic");
  });

  it("cancels the startup deadline and terminates a worker when the match resets", () => {
    const { opponent, jobs, worker } = harness();
    opponent.open(opened());
    opponent.reset();
    expect(jobs.every((job) => job.cancelled)).toBe(true);
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(worker.onmessage).toBeNull();
  });
});

describe("ML turn store", () => {
  it.each(["end", "timeout"] as const)("uses a turn-open plan on %s with a human queue added in the meantime", (reason) => {
    const { opponent, requests, reply } = harness();
    const store = createMatchStore({ initial: seed(), autoArmTimer: false, planningOpponent: opponent });
    store.ensureTurnOpenChecks();
    reply({ kind: "ready" });
    expect(requests[0]?.snapshot.queue?.actions).toEqual([]);
    expect(requests[0]?.context.bank).toEqual({ w: 3, b: 3 });
    store.dispatch({ type: "QUEUE_ACTION", action: humanMove });
    reply({ kind: "plan", requestId: requests[0]!.requestId, actions: [deploy] });

    expect(store.shell().liveSnapshot.queue?.actions).toEqual([{ ...humanMove, seq: 0 }]);
    store.submitTurn(reason);
    expect(store.shell().phase).toBe("resolving");
    expect(store.shell().lastResolve?.queue).toEqual([{ ...humanMove, seq: 0 }, { ...deploy, seq: 1 }]);
    expect(store.shell().economies.b.stored).toBe(0);
    expect(opponent.lastSource()).toBe("ml");
    expect(store.shell().opponentPlanCounts).toEqual({ ml: 1, strategic: 0 });
    store.submitTurn(reason);
    expect(store.shell().economies.b.stored).toBe(0);
    store.cancelEffects();
  });

  it("resolves an early End through Strategic without waiting for the worker", () => {
    const { opponent } = harness();
    const store = createMatchStore({ initial: seed(), autoArmTimer: false, planningOpponent: opponent });
    store.ensureTurnOpenChecks();
    store.dispatch({ type: "QUEUE_ACTION", action: humanMove });
    store.submitTurn("end");
    expect(store.shell().phase).toBe("resolving");
    expect(store.shell().lastResolve?.queue).toContainEqual({ ...humanMove, seq: 0 });
    expect(opponent.lastSource()).toBe("strategic");
    expect(store.shell().opponentPlanCounts).toEqual({ ml: 0, strategic: 1 });
    store.cancelEffects();
  });

  it.each([
    { name: "empty pass", plan: [] },
    { name: "paid deploy", plan: [deploy] },
  ])("preserves a committed ML $name across a mid-resolution reload", ({ plan }) => {
    const { opponent, requests, reply } = harness();
    const store = createMatchStore({ initial: seed(), autoArmTimer: false, planningOpponent: opponent });
    store.ensureTurnOpenChecks();
    reply({ kind: "ready" });
    reply({ kind: "plan", requestId: requests[0]!.requestId, actions: plan });
    store.submitTurn("end");

    saveMatchSession(matchSessionFromState(store.state(), "eclipse", {
      id: "sc-ml-resume",
      startedAt: "2026-01-01T00:00:00Z",
      opponent: "ml",
    }));
    const blob = loadMatchSession()!;
    clearMatchSession();
    store.cancelEffects();

    const resumed = harness();
    const resumedStore = createMatchStore({
      initial: {
        ...createMatchStateFromScfen(blob.scfen),
        ...blob.planningWindow,
        opponentPlanCounts: blob.opponentPlanCounts,
        opponentPlanTurn: blob.opponentPlanTurn,
      },
      autoArmTimer: false,
      planningOpponent: resumed.opponent,
    });
    expect(resumed.startWorker).not.toHaveBeenCalled();
    resumedStore.submitTurn("end");
    expect(resumedStore.shell().opponentPlanCounts).toEqual({ ml: 1, strategic: 0 });
    expect(resumedStore.shell().lastResolve?.queue).toEqual(plan.map((action, seq) => ({ ...action, seq })));
    const bank = plan.length ? 0 : 3;
    expect(resumedStore.shell().economies.b.stored).toBe(bank);
    resumedStore.cancelEffects();
  });

  it("ends the opted-in match at the ladder turn cap", () => {
    const nearCap = OPENING.replace("|0|", "|44|").replace("G:11:11", "G:33:33");
    const state = matchReducer(createMatchStateFromScfen(nearCap), { type: "TURN_OPEN" });
    const submitted = matchReducer(state, { type: "SUBMIT_TURN", reason: "end" });
    expect(submitted.lastResolve?.next).toMatchObject({ turn: 45, phase: "P" });
    expect(matchReducer(submitted, { type: "TIMELINE_DONE" }).phase).toBe("planning");
    const capped = matchReducer(submitted, { type: "TIMELINE_DONE", checkTurnCap: true });
    expect(capped).toMatchObject({ phase: "gameOver", outcome: { winner: null, draw: true } });
    expect(createMatchStateFromScfen(nearCap.replace("|44|", "|45|"), 3, true).phase).toBe("gameOver");
  });
});
