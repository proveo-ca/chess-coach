// SPEC: _spec/ml-webgpu-policy.puml
import { planWithWebPolicy, resilientWebPolicy } from "@chess-coach/starchess-ml/webgpu";
import { afterEach, describe, expect, it, vi } from "vitest";

import { policyBase, warmPolicy } from "~/ml/webPolicy";

const origin = "https://example.org";
const path = "/starchess/ml-policy/" + "a".repeat(64) + "/";
const row = { columns: [1], values: [0.5] };
const batch = { state: row, actions: [row] };

function policy() {
  return {
    score: vi.fn(async () => [17]),
    unload: vi.fn(async () => {}),
    planWithWebPolicy,
    resilientWebPolicy,
  };
}

describe("production ML policy", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("accepts one same-origin version and rejects trial, redirect and malformed paths", () => {
    expect(policyBase(path, origin).href).toBe(origin + path);
    for (const invalid of [path + "?q", path + "../", "//host" + path, "https://host" + path,
      path.replace("ml-policy", "__trial"), path.replace("aa", "")])
      expect(() => policyBase(invalid, origin)).toThrow("Invalid WebLLM policy URL");
  });

  it("keeps CPU available during startup and permanently demotes a failed engine", async () => {
    vi.useFakeTimers();
    const loaded = policy();
    const current = warmPolicy(async () => loaded);
    expect(current()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(0);
    expect(await current()!.score(batch)).toEqual([17]);
    loaded.score.mockRejectedValueOnce(new Error("device lost"));
    const scores = await current()!.score(batch);
    expect(scores).toHaveLength(1);
    expect(Number.isFinite(scores[0])).toBe(true);
    expect(current()).toBeUndefined();
    expect(loaded.unload).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("discards an engine that starts after the cold deadline", async () => {
    vi.useFakeTimers();
    const loaded = policy();
    let finish!: (value: typeof loaded) => void;
    const current = warmPolicy(() => new Promise(resolve => { finish = resolve; }));
    await vi.advanceTimersByTimeAsync(4000);
    finish(loaded);
    await vi.advanceTimersByTimeAsync(0);
    expect(current()).toBeUndefined();
    expect(loaded.unload).toHaveBeenCalledTimes(1);
  });

  it("keeps the worker on CPU after a loading error", async () => {
    vi.useFakeTimers();
    const current = warmPolicy(async () => { throw new Error("blocked"); });
    await vi.advanceTimersByTimeAsync(0);
    expect(current()).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
});
