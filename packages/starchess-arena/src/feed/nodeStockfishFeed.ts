// SPEC: _spec/packages/starchess-arena/arena.puml, _spec/ml-stockfish-gate.puml
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";

import type { EngineFeed, EngineCandidate, EngineSuggestion } from "./types";

type EvalResult = { cp: number | null; mateIn: number | null };
type PendingRead = { resolve: (line: string) => void; reject: (error: Error) => void };

export class StockfishFeedError extends Error {
  constructor(
    readonly code: "timeout" | "engine",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "StockfishFeedError";
  }
}

const timeout = () => new StockfishFeedError("timeout", "Stockfish response deadline expired");
const MAX_REJECTION_REASON_LENGTH = 160;

class NodeUciDriver {
  private proc: ChildProcess | null = null;
  private queue: string[] = [];
  private pending: PendingRead | null = null;
  private rl: ReturnType<typeof createInterface> | null = null;
  private failure: Error | null = null;

  constructor(private readonly cmd: string) {}

  async start(): Promise<string | undefined> {
    const proc = spawn(this.cmd, [], { stdio: ["pipe", "pipe", "pipe"] });
    this.proc = proc;
    this.failure = null;
    const fail = (error: Error) => this.retire(
      proc,
      new StockfishFeedError("engine", "Stockfish process failed", { cause: error }),
    );
    proc.on("error", fail);
    proc.on("close", (code, signal) => fail(new Error(`Stockfish exited (${signal ?? code})`)));
    proc.stdin?.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") fail(error);
    });
    proc.stderr?.resume();
    if (!proc.stdout) throw new StockfishFeedError("engine", "Stockfish stdout is unavailable");
    this.rl = createInterface({ input: proc.stdout });
    this.rl.on("line", (line) => {
      if (this.proc !== proc) return;
      const reason = /^info string CRITICAL ERROR: Command .* failed\. Reason: (.+)$/.exec(line)?.[1];
      if (reason !== undefined) {
        this.retire(proc, new StockfishFeedError("engine", reason.slice(0, MAX_REJECTION_REASON_LENGTH)));
        return;
      }
      const pending = this.pending;
      if (pending) {
        this.pending = null;
        pending.resolve(line);
      } else {
        this.queue.push(line);
      }
    });
    this.send("uci");
    const lines = await this.readUntil("uciok", performance.now() + 5000);
    return lines.find((line) => line.startsWith("id name "))?.slice(8).trim();
  }

  assertRunning(): void {
    if (!this.proc) throw this.failure ?? new StockfishFeedError("engine", "Stockfish is stopped");
  }

  send(command: string): void {
    this.assertRunning();
    if (/[\r\n]/.test(command)) throw new StockfishFeedError("engine", "Illegal newline in UCI command");
    const stdin = this.proc?.stdin;
    if (!stdin?.writable) throw new StockfishFeedError("engine", "Stockfish stdin is unavailable");
    stdin.write(`${command}\n`);
  }

  private async readLine(deadlineMs: number): Promise<string> {
    this.assertRunning();
    const remaining = deadlineMs - performance.now();
    if (remaining <= 0) throw timeout();
    const queued = this.queue.shift();
    if (queued !== undefined) return queued;
    if (this.pending) throw new StockfishFeedError("engine", "Overlapping Stockfish reads");
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending = null;
        reject(timeout());
      }, remaining);
      this.pending = {
        resolve(line) {
          clearTimeout(timer);
          resolve(line);
        },
        reject(error) {
          clearTimeout(timer);
          reject(error);
        },
      };
    });
  }

  async readUntil(stopToken: string, deadlineMs: number): Promise<string[]> {
    const lines: string[] = [];
    for (;;) {
      const line = await this.readLine(deadlineMs);
      if (performance.now() > deadlineMs) throw timeout();
      lines.push(line);
      if (line === stopToken || line.startsWith(`${stopToken} `)) return lines;
    }
  }

  clearLineQueue(): void {
    this.queue = [];
  }

  private retire(proc: ChildProcess, error: Error): void {
    if (this.proc !== proc) return;
    this.proc = null;
    this.failure = error;
    this.rl?.close();
    this.rl = null;
    this.queue = [];
    const pending = this.pending;
    this.pending = null;
    pending?.reject(error);
    proc.stdin?.destroy();
    if (proc.pid !== undefined && proc.exitCode === null && proc.signalCode === null) {
      proc.kill("SIGKILL");
    }
  }

  stop(error = new StockfishFeedError("engine", "Stockfish is stopped")): void {
    if (this.proc) this.retire(this.proc, error);
  }
}

class NodeStockfishEngine {
  private readonly driver: NodeUciDriver;

  constructor(stockfishPath: string) {
    this.driver = new NodeUciDriver(stockfishPath);
  }

  async start(requireReal: boolean): Promise<string | undefined> {
    const engineId = await this.driver.start();
    if (requireReal) {
      if (!engineId) throw new StockfishFeedError("engine", "Stockfish omitted its UCI identity");
      this.driver.send("setoption name Threads value 1");
      this.driver.send("setoption name Hash value 16");
      this.driver.send("isready");
      await this.driver.readUntil("readyok", performance.now() + 5000);
    }
    return engineId;
  }

  stop(error?: StockfishFeedError): void {
    this.driver.stop(error);
  }

  assertRunning(): void {
    this.driver.assertRunning();
  }

  async getEvaluation(fen: string, movetimeMs: number, deadlineMs: number): Promise<EvalResult> {
    if (performance.now() >= deadlineMs) throw timeout();
    this.driver.send(`position fen ${fen}`);
    this.driver.send(`go movetime ${movetimeMs}`);
    let lines: string[];
    try {
      lines = await this.driver.readUntil("bestmove", deadlineMs);
    } finally {
      this.driver.clearLineQueue();
    }
    let result: EvalResult = { cp: null, mateIn: null };
    for (const line of lines) {
      const score = /\bscore (cp|mate) (-?\d+)\b/.exec(line);
      if (score) result = score[1] === "cp"
        ? { cp: Number(score[2]), mateIn: null }
        : { cp: null, mateIn: Number(score[2]) };
    }
    return result;
  }
}

const unscored = (from: string): EngineSuggestion => ({ from, cp: null, mateIn: null, timedOut: true });
export const STOCKFISH_UCI_RESPONSE_HEADROOM_MS = 18;

function strictFeed(engine: NodeStockfishEngine, defaultMs: number): EngineFeed {
  let evaluating = false;
  return {
    name: "node-stockfish",
    async evaluate(candidates, opts) {
      engine.assertRunning();
      if (evaluating) throw new StockfishFeedError("engine", "Overlapping Stockfish evaluations");
      const movetimeMs = opts.movetimeMs || defaultMs;
      if (!Number.isFinite(movetimeMs) || movetimeMs <= 0 ||
          (opts.deadlineMs !== undefined && !Number.isFinite(opts.deadlineMs))) {
        throw new StockfishFeedError("engine", "Invalid Stockfish planning budget");
      }
      const deadlineMs = Math.min(performance.now() + movetimeMs, opts.deadlineMs ?? Infinity);
      const positions = [...new Set(candidates.map(({ fen }) => fen))];
      const scores = new Map<string, EvalResult>();
      evaluating = true;
      try {
        for (const [index, fen] of positions.entries()) {
          const remainingMs = deadlineMs - performance.now() - STOCKFISH_UCI_RESPONSE_HEADROOM_MS;
          const timePerPosition = Math.floor(remainingMs / (positions.length - index)) - 1;
          if (timePerPosition < 1) break;
          scores.set(fen, await engine.getEvaluation(fen, timePerPosition, deadlineMs));
        }
      } catch (cause) {
        const error = cause instanceof StockfishFeedError ? cause
          : new StockfishFeedError("engine", "Stockfish evaluation failed", { cause });
        engine.stop(error);
        throw error;
      } finally {
        evaluating = false;
      }
      return candidates.map(({ from, fen }) => {
        const score = scores.get(fen);
        return score ? { from, ...score, timedOut: false } : unscored(from);
      });
    },
  };
}

function legacyFeed(engine: NodeStockfishEngine, defaultMs: number): EngineFeed {
  return {
    name: "node-stockfish",
    async evaluate(candidates, opts) {
      const per = Math.max(1, Math.floor((opts.movetimeMs || defaultMs) / Math.max(1, candidates.length)));
      const out: EngineSuggestion[] = [];
      for (const { from, fen } of candidates) {
        try {
          const score = await engine.getEvaluation(fen, per, performance.now() + per + 2000);
          out.push({ from, cp: score.mateIn === null ? score.cp ?? 0 : null, mateIn: score.mateIn, timedOut: false });
        } catch {
          engine.stop();
          for (const pending of candidates.slice(out.length)) out.push(unscored(pending.from));
          break;
        }
      }
      return out;
    },
  };
}

const fakeFeed: EngineFeed = {
  name: "fake-stockfish",
  async evaluate(candidates: readonly EngineCandidate[]) {
    return candidates.map(({ from, fen }) => {
      let hash = 0;
      for (let i = 0; i < fen.length; i++) hash = (hash * 31 + fen.charCodeAt(i)) | 0;
      return { from, cp: (hash % 600) - 300, mateIn: 0, timedOut: false };
    });
  },
};

export const createArenaFeed = async (
  movetimeMs: number,
  options: { stockfishPath?: string; requireReal?: boolean } = {},
): Promise<{ feed: EngineFeed; stop: () => void; engineId?: string }> => {
  const stockfishPath = options.stockfishPath ?? process.env.STOCKFISH_PATH ?? "stockfish";
  const requireReal = options.requireReal === true;
  const engine = new NodeStockfishEngine(stockfishPath);
  try {
    const engineId = await engine.start(requireReal);
    const warmup = await engine.getEvaluation(
      "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      10,
      performance.now() + 2010,
    );
    if (requireReal && warmup.cp === null && warmup.mateIn === null) {
      throw new StockfishFeedError("engine", "Stockfish warmup returned no evaluation");
    }
    return {
      feed: requireReal ? strictFeed(engine, movetimeMs) : legacyFeed(engine, movetimeMs),
      stop: () => engine.stop(),
      engineId,
    };
  } catch (error) {
    engine.stop();
    if (requireReal) throw error;
    return { feed: fakeFeed, stop: () => {} };
  }
};
