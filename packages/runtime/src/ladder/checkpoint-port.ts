// SPEC: _spec/ladder-gate.puml, _spec/policy-io.puml
import type {} from "bun";
import { decodeScoreResponseFor, MAX_INFERENCE_BYTES } from "@chess-coach/contracts";
import type { ScoreRequestIdentity } from "@chess-coach/contracts";
import type { FrozenScorePort } from "../policy-session";

export type CheckpointScorerOptions = {
  /** Absolute path to the policy-score binary. */
  executable: string;
  /** Absolute path to the model config JSON. */
  configPath: string;
  /** Absolute path to the native record (.bpk). */
  recordPath: string;
  /** 64-hex SHA-256 identity of the record bytes. */
  modelId: string;
  clockNs: () => bigint;
  /** Backstop deadline for the scorer's lifetime. */
  workDeadlineNs: bigint;
  /**
   * Per-call budget (ms): each one-shot child is killed at this deadline, so a
   * hung child dies with the window that abandoned it instead of holding the
   * process for the full work deadline. Defaults to the full remaining work
   * deadline (one-shot CLI usage).
   */
  windowBudgetMs?: number;
};

/**
 * One `policy-score CONFIG RECORD` one-shot per `score()`, mirroring the
 * match path's FrozenScorer lifecycle (bounded streams, deadline race,
 * SIGKILL on failure) but decoding through the fast identity path — the
 * defensive response re-parse costs ~1.4s per full-candidate window and a
 * gate campaign would pay it once per window for ~45 minutes.
 */
export class CheckpointScorer implements FrozenScorePort {
  private child: Bun.Subprocess<"pipe", "pipe", "pipe"> | null = null;
  private closed = false;
  private busy = false;
  constructor(private readonly options: CheckpointScorerOptions) {
    const { executable, configPath, recordPath, modelId } = options;
    if (![executable, configPath, recordPath].every((path) => path.startsWith("/") && !path.includes("\0")) ||
      !/^[a-f0-9]{64}$/.test(modelId)) throw new Error("Checkpoint scorer: CONFIGURATION");
  }
  async score(requestJson: string): Promise<{ json: string; receivedNs: bigint }> {
    if (this.closed || this.busy) throw new Error("Checkpoint scorer: CLOSED_OR_PENDING");
    this.busy = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const budgetNs = this.options.windowBudgetMs === undefined
        ? this.options.workDeadlineNs - this.options.clockNs()
        : BigInt(Math.max(1, Math.trunc(this.options.windowBudgetMs))) * 1_000_000n;
      const callDeadlineNs = this.options.clockNs() + budgetNs > this.options.workDeadlineNs
        ? this.options.workDeadlineNs
        : this.options.clockNs() + budgetNs;
      if (Buffer.byteLength(requestJson) > MAX_INFERENCE_BYTES || this.options.clockNs() >= callDeadlineNs) {
        throw new Error("Checkpoint scorer: BOUND_OR_DEADLINE");
      }
      // Contract: the caller sends `encodeScoreRequestChecked` output; only
      // the header is read here — the response matches its identity.
      const request = JSON.parse(requestJson) as Record<string, unknown>;
      const identity: ScoreRequestIdentity = {
        version: request.version as ScoreRequestIdentity["version"],
        featureVersion: request.featureVersion as string,
        requestId: request.requestId as string,
        modelId: request.modelId as string,
        rows: request.rows as number,
      };
      if (identity.modelId !== this.options.modelId) throw new Error("Checkpoint scorer: MODEL");
      const child = Bun.spawn([this.options.executable, this.options.configPath, this.options.recordPath], { stdin: "pipe", stdout: "pipe", stderr: "pipe",
        env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: "/nonexistent", RAYON_NUM_THREADS: "2" } });
      this.child = child;
      const read = async (stream: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array> => {
        let size = 0; const chunks: Uint8Array[] = [];
        for await (const chunk of stream) {
          size += chunk.byteLength;
          if (size > limit) throw new Error("Checkpoint scorer: OUTPUT_BOUND");
          chunks.push(chunk);
        }
        return Buffer.concat(chunks);
      };
      const exchange = Promise.all([read(child.stdout, 65536), read(child.stderr, 65536), child.exited,
        Promise.resolve().then(async () => { child.stdin.write(requestJson); await child.stdin.end(); })]);
      const expired = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Checkpoint scorer: DEADLINE")), Number((callDeadlineNs - this.options.clockNs() + 999999n) / 1000000n)); });
      const [out, error, exit] = await Promise.race([exchange, expired]);
      const receivedNs = this.options.clockNs();
      if (this.closed || receivedNs >= callDeadlineNs || exit !== 0 || error.byteLength !== 0) throw new Error("Checkpoint scorer: EXIT_OR_DEADLINE");
      const response = new TextDecoder("utf-8", { fatal: true }).decode(out);
      decodeScoreResponseFor(response, identity);
      this.child = null;
      return { json: response, receivedNs };
    } catch (error) { await this.shutdown(error); throw error; }
    finally { if (timer !== undefined) clearTimeout(timer); this.busy = false; }
  }
  async close(): Promise<void> {
    if (this.closed || this.busy || this.child !== null) throw new Error("Checkpoint scorer: CLOSE_PHASE");
    this.closed = true;
  }
  async shutdown(_reason: unknown): Promise<void> {
    this.closed = true;
    if (this.child !== null) {
      const child = this.child;
      if (child.exitCode === null) child.kill("SIGKILL");
      try { await child.stdin.end(); } catch {}
      await child.exited;
      this.child = null;
    }
  }
}
