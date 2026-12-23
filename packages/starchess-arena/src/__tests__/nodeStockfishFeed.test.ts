// SPEC: _spec/ml-stockfish-gate.puml
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";

import { createArenaFeed } from "../feed/nodeStockfishFeed";

const temporary: string[] = [];
const rejectionReason = "Unsupported position. Too many pieces for WHITE. " + "x".repeat(300);

function fixturePath() {
  const dir = mkdtempSync(fileURLToPath(new URL("./.uci-test-", import.meta.url)));
  temporary.push(dir);
  return join(dir, "stockfish");
}

function fixture() {
  const executable = fixturePath();
  writeFileSync(executable, `#!/usr/bin/env node
import { createInterface } from "node:readline";
let fen = "";
let calls = 0;
let singleThread = false;
let smallHash = false;
for await (const line of createInterface({ input: process.stdin })) {
  if (line === "uci") process.stdout.write("id name Stockfish fixture\\nuciok\\n");
  else if (line === "setoption name Threads value 1") singleThread = true;
  else if (line === "setoption name Hash value 16") smallHash = true;
  else if (line === "isready") console.log("readyok");
  else if (line.startsWith("position fen ")) {
    fen = line.slice(13);
    if (fen === "unsupported-projection") {
      process.stdout.write("info string CRITICAL ERROR: Command \`" + line + "\` failed. Reason: " + ${JSON.stringify(rejectionReason)} + "\\n", () => process.exit(1));
      break;
    }
  }
  else if (line.startsWith("go movetime ")) {
    if (fen === "exited") process.exit(7);
    if (fen === "stalled") continue;
    calls++;
    if (singleThread && smallHash && fen !== "unscored") console.log("info depth 1 score cp " + calls);
    console.log("bestmove (none)");
  }
}
`, { mode: 0o700 });
  return executable;
}

afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true });
});

it("requires a native engine in strict mode and preserves the legacy fake fallback", async () => {
  const stockfishPath = fixturePath();
  await expect(createArenaFeed(50, { stockfishPath, requireReal: true }))
    .rejects.toMatchObject({ code: "engine" });
  const legacy = await createArenaFeed(50, { stockfishPath });
  try {
    expect(legacy.feed.name).toBe("fake-stockfish");
  } finally {
    legacy.stop();
  }
});

it("pins the UCI options, scores each unique FEN once, and preserves row identity", async () => {
  const created = await createArenaFeed(500, { stockfishPath: fixture(), requireReal: true });
  try {
    expect(created.engineId).toBe("Stockfish fixture");
    const rows = await created.feed.evaluate([
      { fen: "first", from: "a" },
      { fen: "second", from: "b" },
      { fen: "first", from: "c" },
      { fen: "unscored", from: "d" },
    ], { movetimeMs: 500 });
    expect(rows).toEqual([
      { from: "a", cp: 2, mateIn: null, timedOut: false },
      { from: "b", cp: 3, mateIn: null, timedOut: false },
      { from: "c", cp: 2, mateIn: null, timedOut: false },
      { from: "d", cp: null, mateIn: null, timedOut: false },
    ]);
  } finally {
    created.stop();
  }
});

it("skips requests after the deadline and retires a worker that misses a response deadline", async () => {
  const created = await createArenaFeed(500, { stockfishPath: fixture(), requireReal: true });
  try {
    const skipped = await created.feed.evaluate([{ fen: "ordinary", from: "a" }], {
      movetimeMs: 500,
      deadlineMs: performance.now() - 1,
    });
    expect(skipped).toEqual([{ from: "a", cp: null, mateIn: null, timedOut: true }]);
    const accepted = await created.feed.evaluate([{ fen: "ordinary", from: "b" }], { movetimeMs: 500 });
    expect(accepted[0]?.cp).toBe(2);
    await expect(created.feed.evaluate([{ fen: "stalled", from: "c" }], {
      movetimeMs: 500,
      deadlineMs: performance.now() + 120,
    })).rejects.toMatchObject({ code: "timeout" });
    await expect(created.feed.evaluate([{ fen: "ordinary", from: "d" }], { movetimeMs: 500 }))
      .rejects.toMatchObject({ code: "timeout" });
  } finally {
    created.stop();
  }
});

it("rejects an engine exit during a candidate request", async () => {
  const created = await createArenaFeed(500, { stockfishPath: fixture(), requireReal: true });
  try {
    await expect(created.feed.evaluate([{ fen: "exited", from: "a" }], { movetimeMs: 500 }))
      .rejects.toMatchObject({ code: "engine" });
  } finally {
    created.stop();
  }
});

it("retains the bounded rejection reason from stdout and retires the engine", async () => {
  const created = await createArenaFeed(500, { stockfishPath: fixture(), requireReal: true });
  try {
    const expected = { code: "engine", message: rejectionReason.slice(0, 160) };
    await expect(created.feed.evaluate([{ fen: "unsupported-projection", from: "a" }], { movetimeMs: 500 }))
      .rejects.toMatchObject(expected);
    await expect(created.feed.evaluate([{ fen: "ordinary", from: "b" }], { movetimeMs: 500 }))
      .rejects.toMatchObject(expected);
  } finally {
    created.stop();
  }
});

it("retires a legacy worker after a timeout and leaves the remaining rows unscored", async () => {
  const created = await createArenaFeed(1, { stockfishPath: fixture() });
  try {
    expect(created.feed.name).toBe("node-stockfish");
    const rows = await created.feed.evaluate([
      { fen: "ordinary", from: "a" },
      { fen: "stalled", from: "b" },
      { fen: "ordinary", from: "c" },
    ], { movetimeMs: 1 });
    expect(rows).toEqual([
      { from: "a", cp: 0, mateIn: null, timedOut: false },
      { from: "b", cp: null, mateIn: null, timedOut: true },
      { from: "c", cp: null, mateIn: null, timedOut: true },
    ]);
    const later = await created.feed.evaluate([{ fen: "ordinary", from: "d" }], { movetimeMs: 1 });
    expect(later).toEqual([{ from: "d", cp: null, mateIn: null, timedOut: true }]);
  } finally {
    created.stop();
  }
});
