// SPEC: _spec/ml-direct-policy.puml
import { createHash, webcrypto } from "node:crypto";
import { observeMlParent } from "@chess-coach/starchess-ml";
import { PARAMS, planDirect } from "@chess-coach/starchess-ml/direct-policy";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createMatchStateFromScfen, matchReducer } from "~/app/matchReducer";
import { STAR_STARTING_SCFEN } from "~/app/seeds";
import type { MlWorkerReply, MlWorkerRequest } from "~/types/mlOpponent";

const payload = {
  version: "starchess.direct-policy.v1",
  source: "a".repeat(64),
  params: Array<number>(PARAMS).fill(0.01),
};
const id = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
const checkpoint = { ...payload, id };

async function boot(body: string) {
  vi.resetModules();
  vi.stubEnv("MODE", "direct");
  vi.stubEnv("VITE_STARC_DIRECT_ID", id);
  vi.stubGlobal("crypto", webcrypto);
  const port = {
    location: { origin: "http://localhost:5173" },
    onmessage: null as null | ((event: { data: MlWorkerRequest }) => Promise<void>),
    postMessage: vi.fn<(reply: MlWorkerReply) => void>(),
  };
  vi.stubGlobal("self", port);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(body)));
  await import("~/ml/opponent.worker");
  await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalled());
  return port;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("direct worker", () => {
  it.each(["disabled", "unavailable"])("uses the pinned direct weights when WebLLM is %s", async gpu => {
    vi.stubEnv("VITE_STARC_WEBGPU", gpu === "disabled" ? "0" : "1");
    vi.stubEnv("VITE_STARC_POLICY_URL", "/invalid/");
    vi.stubGlobal("navigator", { gpu: {} });
    const port = await boot(JSON.stringify(checkpoint));
    expect(fetch).toHaveBeenCalledWith(new URL("/starchess/__direct/checkpoint.json", port.location.origin), { redirect: "error" });
    expect(port.postMessage).toHaveBeenCalledWith({ kind: "ready" });
    const initial = createMatchStateFromScfen(STAR_STARTING_SCFEN);
    const snapshot = matchReducer(initial, { type: "TURN_OPEN" }).liveSnapshot;
    const context = { side: "b", bank: snapshot.stored! } as const;
    const actions = planDirect(observeMlParent(snapshot, context), Float64Array.from(payload.params));
    expect(actions.length).toBeGreaterThan(0);
    await port.onmessage!({ data: {
      requestId: 1, snapshot, context, seed: 5, history: { opening: initial.liveSnapshot, turns: [] },
    } });
    expect(port.postMessage).toHaveBeenLastCalledWith({ kind: "plan", requestId: 1, modelId: id, backend: "cpu", actions });
    await port.onmessage!({ data: {
      requestId: 2, snapshot: { ...snapshot, turn: snapshot.turn + 1 }, context, seed: 5,
      history: { opening: initial.liveSnapshot, turns: [] },
    } });
    expect(port.postMessage).toHaveBeenLastCalledWith({ kind: "rejected", requestId: 2 });
  });

  it("rejects altered weights with the original model ID", async () => {
    const port = await boot(JSON.stringify({ ...checkpoint, params: [0.02, ...payload.params.slice(1)] }));
    expect(port.postMessage).toHaveBeenCalledWith({ kind: "unavailable" });
    expect(port.onmessage).toBeNull();
  });

  it("rejects a trial and direct checkpoint running together before fetching", async () => {
    vi.stubEnv("VITE_STARC_TRIAL_ID", "b".repeat(64));
    const port = await boot(JSON.stringify(checkpoint));
    expect(fetch).not.toHaveBeenCalled();
    expect(port.postMessage).toHaveBeenCalledWith({ kind: "unavailable" });
    expect(port.onmessage).toBeNull();
  });
});
