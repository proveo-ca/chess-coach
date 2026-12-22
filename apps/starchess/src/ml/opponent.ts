// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml, _spec/ml-blind-trial.puml, _spec/ml-direct-policy.puml
import {
  MAX_STORED_MATERIAL,
  SPECIAL_REGISTRY,
  UNIT_COST,
  applyCandidate,
  formatScFen,
  mulberry32,
  seedAttackerMemory,
  seedCcIntelForOpening,
  seedKvsForOpening,
  seedRunnerMemory,
  strategicAdjutant,
  updateAttackersForSnap,
  updateCcIntelForSnap,
  updateKvsForSnap,
  updateRunnersForSnap,
  witnessFromEndTurn,
  type ScActionInput,
  type ScFenSnapshot,
  type StarChessColor,
} from "@chess-coach/starchess-core";
import { createSignal } from "solid-js";

import { schedule } from "~/adapters/timers";
import type { beginTrial, FallbackReason } from "~/ml/trial";
import type { MatchState } from "~/types/match";
import type { MlWorkerReply, MlWorkerRequest, StagedOpponentTurn } from "~/types/mlOpponent";
import type { Cancel } from "~/types/ports";

const STARTUP_LIMIT_MS = 4_000;
const PLAN_LIMIT_MS = 500;
const SQUARE = /^[a-h][1-8]$/;

type WorkerPort = Pick<Worker, "onmessage" | "onmessageerror" | "onerror" | "postMessage" | "terminate">;
type PlanSource = "ml" | "strategic";

const createWorker = (name?: string): WorkerPort => new Worker(new URL("./opponent.worker.ts", import.meta.url), { type: "module", name });

const turnSeed = (matchId: string, turn: number): number => {
  let seed = 2166136261;
  for (const char of matchId) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619);
  return seed ^ turn;
};

const bankAtOpen = (state: MatchState) => ({
  w: Math.min(MAX_STORED_MATERIAL, state.economies.w.stored + state.planningMineralSpend.w),
  b: Math.min(MAX_STORED_MATERIAL, state.economies.b.stored + state.planningMineralSpend.b),
});

function planningParent(state: MatchState): ScFenSnapshot {
  const snapshot = state.liveSnapshot;
  return {
    ...snapshot,
    gas: { ...snapshot.gasIncome },
    queue: { actions: [] },
    stored: bankAtOpen(state),
  };
}

function validActions(value: unknown, side: StarChessColor, limit: number): value is readonly ScActionInput[] {
  if (!Array.isArray(value) || value.length > limit) return false;
  return value.every((item: unknown) => {
    if (!item || typeof item !== "object" || Object.getPrototypeOf(item) !== Object.prototype) return false;
    const { color, from, kind, promotion, timing, to, unit } = item as Record<string, unknown>;
    if (color !== side || typeof kind !== "string" || typeof from !== "string" || !SQUARE.test(from)) return false;
    if (to !== undefined && (typeof to !== "string" || !SQUARE.test(to))) return false;
    if (promotion !== undefined && (typeof promotion !== "string" || !/^[nbrq]$/.test(promotion))) return false;
    if (unit !== undefined && (typeof unit !== "string" || !/^[pnbrq]$/.test(unit))) return false;
    if (timing === "C") return kind === "classical" && to !== undefined && unit === undefined;
    if (timing !== "B" && timing !== "F" || !Object.hasOwn(SPECIAL_REGISTRY, kind)) return false;
    if (kind === "deploy") return unit !== undefined && to !== undefined && promotion === undefined;
    return unit === undefined && (promotion === undefined || kind === "stimStep");
  });
}

export function admitOpponentPlan(
  state: MatchState,
  side: StarChessColor,
  actions: readonly ScActionInput[],
): MatchState | null {
  const { liveSnapshot } = state;
  if (!validActions(actions, side, liveSnapshot.gas[side] + 1)) return null;
  if (actions.length === 0) return state;
  const amount = actions.reduce((sum, action) =>
    sum + (action.kind === "deploy" && action.unit ? UNIT_COST[action.unit] : 0), 0);
  const economy = state.economies[side];
  if (amount > economy.stored) return null;

  try {
    const result = applyCandidate(liveSnapshot, { actions: [...actions], score: 0 }, side);
    if (!result) return null;
    const economies = amount === 0 ? state.economies : {
      ...state.economies,
      [side]: { stored: economy.stored - amount, deployed: economy.deployed + amount },
    };
    return {
      ...state,
      liveSnapshot: { ...result.snapshot, stored: { w: economies.w.stored, b: economies.b.stored } },
      economies,
      planningMineralSpend: {
        ...state.planningMineralSpend,
        [side]: state.planningMineralSpend[side] + amount,
      },
    };
  } catch {
    return null;
  }
}

export function createMlOpponent({
  side,
  matchId,
  trial,
  startWorker = () => createWorker(trial?.modelId),
  delay = schedule,
  now = () => performance.now(),
}: {
  side: StarChessColor;
  matchId: string;
  trial?: ReturnType<typeof beginTrial>;
  startWorker?: () => WorkerPort;
  delay?: (ms: number, callback: () => void) => Cancel;
  now?: () => number;
}) {
  const direct = import.meta.env.DEV && import.meta.env.MODE === "direct";
  if (direct && (trial || !/^[a-f0-9]{64}$/.test(import.meta.env.VITE_STARC_DIRECT_ID)))
    throw new Error("Invalid direct configuration");
  type Window = {
    key: string;
    request: MlWorkerRequest;
    actions?: readonly ScActionInput[];
    startedAt?: number;
    elapsedMs?: number;
    fallback?: FallbackReason;
    retried?: boolean;
    resume?: () => void;
  };
  type Job = { window: Window; expiresAt: number; cancel: Cancel };

  const [ready, setReady] = createSignal(false);
  const [lastSource, setLastSource] = createSignal<PlanSource>();
  let worker: WorkerPort | undefined;
  let online = false;
  let unavailable = false;
  let requestId = 0;
  let window: Window | undefined;
  let job: Job | undefined;
  let cancelStartup: Cancel | undefined;

  let opening: ScFenSnapshot | undefined;
  let cursor = 0;
  let seen: ReturnType<typeof seedKvsForOpening> | undefined;
  let intel = seedCcIntelForOpening();
  let runners = seedRunnerMemory();
  let attackers = seedAttackerMemory();

  const stopWorker = () => {
    cancelStartup?.();
    cancelStartup = undefined;
    job?.cancel();
    job = undefined;
    if (worker) {
      const port = worker;
      worker = undefined;
      port.onmessage = null;
      port.onmessageerror = null;
      port.onerror = null;
      port.terminate();
    }
    online = false;
  };

  const elapsed = (turn: Window) =>
    turn.startedAt === undefined ? 0 : Math.max(0, Math.round((now() - turn.startedAt) * 100) / 100);

  const measure = (turn: Window, reason?: FallbackReason) => {
    if (!trial || turn.elapsedMs !== undefined) return;
    turn.elapsedMs = elapsed(turn);
    turn.fallback = reason;
  };

  const fail = (reason: FallbackReason = "unavailable") => {
    if (window) measure(window, reason);
    stopWorker();
    if (direct && window && !window.retried && !window.actions) {
      window.retried = true;
      window.request = { ...window.request, requestId: ++requestId };
      start();
      return;
    }
    unavailable = true;
  };

  const send = () => {
    if (!worker || !online || job || !window || window.actions !== undefined) return;
    const requestId = window.request.requestId;
    const sentAt = now();
    if (trial) window.startedAt = sentAt;
    job = { window, expiresAt: sentAt + PLAN_LIMIT_MS, cancel: delay(PLAN_LIMIT_MS, () => expire(requestId)) };
    try {
      worker.postMessage(window.request);
    } catch {
      expire(requestId, "worker-error");
    }
  };

  const expire = (requestId: number, reason: FallbackReason = "timeout") => {
    if (!job || job.window.request.requestId !== requestId) return;
    if (direct) return fail(reason);
    measure(job.window, reason);
    const nextIsWaiting = window && window !== job.window;
    stopWorker();
    if (nextIsWaiting) start();
  };

  const start = () => {
    if (worker || unavailable) return;
    try {
      const port = startWorker();
      worker = port;
      const onUnavailable = () => { if (worker === port) fail("worker-error"); };
      cancelStartup = delay(STARTUP_LIMIT_MS, () => { if (worker === port) fail("startup-timeout"); });
      port.onerror = onUnavailable;
      port.onmessageerror = onUnavailable;
      port.onmessage = ({ data }: MessageEvent<MlWorkerReply>) => {
        if (worker !== port) return;
        if (data?.kind === "ready") {
          cancelStartup?.();
          cancelStartup = undefined;
          online = true;
          send();
          return;
        }
        if (data?.kind === "unavailable") {
          fail();
          return;
        }
        if (!job || data?.requestId !== job.window.request.requestId) return;
        const finished = job;
        if (now() > finished.expiresAt) {
          expire(data.requestId);
          return;
        }
        finished.cancel();
        job = undefined;
        if (window === finished.window) {
          const reject = (reason: FallbackReason) => direct ? fail(reason) : measure(finished.window, reason);
          if (data.kind !== "plan") reject("rejected");
          else if (direct && data.modelId !== import.meta.env.VITE_STARC_DIRECT_ID) reject("model-mismatch");
          else if (direct && data.backend !== "webllm" && data.backend !== "cpu") reject("backend-mismatch");
          else if (trial && data.modelId !== trial.modelId) reject("model-mismatch");
          else if (trial && data.backend !== trial.backend) reject("backend-mismatch");
          else if (!validActions(data.actions, side, window.request.snapshot.gas[side] + 1)) reject("invalid-plan");
          else {
            measure(window);
            window.actions = data.actions;
            setReady(true);
            window.resume?.();
          }
        } else {
          send();
        }
      };
    } catch {
      fail();
    }
  };

  const capture = (state: MatchState): Window => {
    const snapshot = planningParent(state);
    const firstSnapshot = state.settledSnapshots[0] ?? snapshot;
    if (!direct && firstSnapshot !== opening) {
      opening = firstSnapshot;
      seen = seedKvsForOpening(opening);
      cursor = 0;
      intel = seedCcIntelForOpening();
      runners = seedRunnerMemory();
      attackers = seedAttackerMemory();
    }
    for (const result of direct ? [] : state.settledResolves.slice(cursor)) {
      const witness = witnessFromEndTurn(result);
      seen = updateKvsForSnap(seen ?? seedKvsForOpening(firstSnapshot), result.next, witness);
      intel = updateCcIntelForSnap(intel, result.next);
      runners = updateRunnersForSnap(runners, result.next, witness);
      attackers = updateAttackersForSnap(attackers, result.next, witness);
    }
    cursor = state.settledResolves.length;
    return {
      key: formatScFen(snapshot),
      request: {
        requestId: ++requestId,
        snapshot,
        seed: turnSeed(matchId, snapshot.turn),
        context: direct ? { side, bank: snapshot.stored! } : {
          side,
          bank: snapshot.stored!,
          kvs: seen?.perSide[side],
          ccIntel: intel.perSide[side],
          runnerMemory: runners.perSide[side],
          attackerMemory: attackers.perSide[side],
        },
        history: {
          opening: firstSnapshot,
          turns: state.settledResolves.map((resolve, index) => ({
            actions: resolve.queue,
            next: state.settledSnapshots[index + 1] ?? resolve.next,
          })),
        },
      },
    };
  };

  const open = (state: MatchState) => {
    setReady(false);
    if (state.opponentPlanTurn === state.liveSnapshot.turn ||
        state.liveSnapshot.queue?.actions.some((action) => action.color === side)) {
      window = undefined;
      return;
    }
    window = capture(state);
    if (direct) unavailable = false;
    if (trial) {
      window.startedAt = now();
      if (unavailable) measure(window, "unavailable");
    }
    start();
    send();
  };

  const stage = (state: MatchState): StagedOpponentTurn | undefined => {
    if (state.opponentPlanTurn === state.liveSnapshot.turn ||
        state.liveSnapshot.queue?.actions.some((action) => action.color === side)) return;
    const current = window;
    const fresh = current && current.key === formatScFen(planningParent(state));
    const turn = fresh ? current : capture(state);
    const elapsedMs = trial ? turn.elapsedMs ?? elapsed(turn) : 0;
    const fallback = turn.fallback ?? (!fresh ? "stale" : turn.actions === undefined ? "pending" : "admission");
    let staged = turn.actions !== undefined && admitOpponentPlan(state, side, turn.actions);
    let source: PlanSource = "ml";
    if (!staged && direct) return;
    if (!staged) {
      const { snapshot, context, seed } = turn.request;
      const { kvs, ccIntel, runnerMemory, attackerMemory } = context;
      try {
        const chosen = strategicAdjutant(snapshot, {
          color: side,
          storedFor: (color) => context.bank[color],
          kvs,
          ccIntel,
          runnerMemory,
          attackerMemory,
          rng: mulberry32(seed),
        });
        const actions = (chosen.snapshot.queue?.actions ?? []).map(({ seq: _seq, ...action }) => action);
        staged = admitOpponentPlan(state, side, actions);
      } catch {
        return;
      }
      source = "strategic";
    }
    if (!staged) return;
    const counts = staged.opponentPlanCounts;
    return {
      state: {
        ...staged,
        opponentPlanTurn: state.liveSnapshot.turn,
        ...(counts ? { opponentPlanCounts: { ...counts, [source]: counts[source] + 1 } } : {}),
      },
      committed: () => {
        if (window !== current) return;
        window = undefined;
        setReady(false);
        setLastSource(source);
        if (trial) {
          if (source === "strategic") trial.record(turn.request.snapshot.turn, source,
            { backend: source, elapsedMs, fallback });
          else trial.record(turn.request.snapshot.turn, trial.modelId,
            { backend: trial.backend, elapsedMs, fallback: null });
        }
      },
    };
  };

  const reset = () => {
    stopWorker();
    window = undefined;
    unavailable = false;
    opening = undefined;
    setReady(false);
    setLastSource(undefined);
  };

  const deferSubmit = (state: MatchState, resume: () => void) => {
    if (state.opponentPlanTurn === state.liveSnapshot.turn ||
        state.liveSnapshot.queue?.actions.some((action) => action.color === side)) return false;
    if (unavailable || !window || window.key !== formatScFen(planningParent(state))) open(state);
    if (window) {
      window.resume = resume;
      if (window.actions !== undefined) {
        window.actions = undefined;
        setReady(false);
        fail("admission");
      }
    }
    return true;
  };

  return { open, stage, reset, ready, lastSource, finishTrial: trial?.finish, deferSubmit: direct ? deferSubmit : undefined };
}
