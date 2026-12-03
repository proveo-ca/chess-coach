// SPEC: _spec/ladder-runtime.puml
import { createHash } from "node:crypto";
import { decodeObservation, decodeScoreResponseFor, encodeScoreRequestChecked } from "@chess-coach/contracts";
import type { Candidate, ScoreRequest } from "@chess-coach/contracts";
import { encodeFeatures, enumerateCandidates } from "@chess-coach/policy";
import { selectedIndex } from "../policy-session";
import type { FrozenScorePort } from "../policy-session";
import { injectedCandidateRow } from "./candidate-row";
import { planKey } from "./coverage";
import { LadderTimeoutError } from "./drivers";
import type { LadderPlan, LadderRecipientContext, LadderSideDriver } from "./drivers";

export type { FrozenScorePort };

export type MlScriptOptions = {
  port: FrozenScorePort;
  /** 64-hex identity — also stamped into every record's provenance. */
  modelId: string;
  /** Strength measurement defaults to deterministic argmax; sample is for BC episode collection. */
  mode?: "argmax" | "sample";
  /** "disabled" while measuring ML strength; "pass" is smoke mode only. */
  fallback?: "disabled" | "pass";
};

/**
 * The evaluated-policy driver.
 */
export function mlScript(scriptId: string, options: MlScriptOptions): {
  kind: "recipient";
  scriptId: string;
  plan(ctx: LadderRecipientContext): Promise<LadderPlan>;
} {
  if (!/^[A-Za-z0-9._:-]{1,64}$/.test(scriptId)) throw new Error("Ml script: SCRIPT_ID");
  if (!/^[a-f0-9]{64}$/.test(options.modelId)) throw new Error("Ml script: MODEL_ID");
  const port = options.port;
  const modelId = options.modelId;
  const mode = options.mode ?? "argmax";
  const fallback = options.fallback ?? "disabled";

  return {
    kind: "recipient",
    scriptId,
    async plan(ctx: LadderRecipientContext): Promise<LadderPlan> {
      const observation = decodeObservation(ctx.observationJson);
      if (observation.side !== ctx.side) throw new Error(`Ml script: SIDE ${observation.side}`);

      const enumerated = enumerateCandidates(ctx.observationJson).candidates;
      const keys = enumerated.map((candidate) => planKey(candidate.actions));
      let candidates: readonly Candidate[] = enumerated;
      let injectedCount: 0 | 1 = 0;
      if (ctx.injectedActions !== undefined) {
        const injected = injectedCandidateRow(ctx.injectedActions, ctx.side);
        if (injected === null) throw new Error("Ml script: INJECTED_ROW");
        if (!keys.includes(injected.key)) {
          const candidate: Candidate = { version: "chess-coach.candidate.v1", actions: [...injected.actions] };
          candidates = [...enumerated, candidate];
          keys.push(injected.key);
          injectedCount = 1;
        }
      }
      const features = encodeFeatures(
        ctx.observationJson,
        candidates.map((candidate) => JSON.stringify(candidate)),
      );
      const observationDigest = createHash("sha256").update(ctx.observationJson).digest("hex");
      const request: ScoreRequest = {
        version: "chess-coach.inference.v2",
        featureVersion: features.featureVersion,
        requestId: `ml:${ctx.side}:${observationDigest.slice(0, 16)}`,
        modelId,
        rows: features.rows,
        values: Array.from(features.values),
      };

      const internalBudgetMs = Math.max(1, Math.trunc(ctx.budgetMs * 0.9));
      const encoded = encodeScoreRequestChecked(request);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const expired = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new LadderTimeoutError(ctx.side)), internalBudgetMs);
      });
      let raw: { json: string; receivedNs: bigint };
      try {
        raw = await Promise.race([port.score(encoded.json), expired]);
      } catch (error) {
        if (error instanceof LadderTimeoutError && fallback === "pass") {
          return { actions: [], fallback: true };
        }
        throw error;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }

      const response = decodeScoreResponseFor(raw.json, encoded.identity);
      const uniform = mode === "sample" ? ctx.rng() : null;
      const index = selectedIndex(response.logits, keys, mode, uniform);
      return { actions: candidates[index]!.actions, injectedCount };
    },
  };
}

/** Test scorer: receives the parsed wire request (rows/values identity only). */
export type MlScorerFn = (request: ScoreRequest) => Promise<readonly number[]> | readonly number[];

/** Wrap a deterministic scorer function as a FrozenScorePort. */
export function portFromScorerFn(fn: MlScorerFn, options?: { delayMs?: number }): FrozenScorePort {
  const delayMs = Math.max(0, Math.trunc(options?.delayMs ?? 0));
  return {
    async score(requestJson: string) {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      const request = JSON.parse(requestJson) as ScoreRequest;
      const logits = await fn(request);
      const response = {
        version: request.version,
        featureVersion: request.featureVersion,
        requestId: request.requestId,
        modelId: request.modelId,
        logits: [...logits],
      };
      return { json: JSON.stringify(response), receivedNs: process.hrtime.bigint() };
    },
  };
}

/** Deterministic diverse scorer: per-row logits derived from a seed + request id. */
export function hashScorer(seed: number): FrozenScorePort {
  return portFromScorerFn((request) =>
    Array.from({ length: request.rows }, (_, row) => {
      const bytes = createHash("sha256").update(JSON.stringify([seed, request.requestId, row])).digest();
      return (bytes.readUInt32BE(0) / 0xffff_ffff) * 2 - 1;
    }),
  );
}

/** Quiet type-only reference so the driver union stays importable for configs. */
export type { LadderSideDriver };
