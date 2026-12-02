// SPEC: _spec/ladder-runtime.puml
import { createHash } from "node:crypto";
import { streamStateShape } from "../../../contracts/src/episode";
import type { StreamState } from "../../../contracts/src/episode";
import { mulberry32 } from "@chess-coach/starchess-core";

export const LADDER_STREAM_VERSION = "chess-coach.ladder-stream-v1";

/** Fixed bootstrap seed — the same records always produce the same confidence intervals. */
export const LADDER_BOOTSTRAP_SEED = 0x5eed_c0de;

export type LadderStreamPurpose = "opening" | "strategic" | "selection" | "probe";

/**
 * Hash-derived per-scope/side/purpose stream state, shaped like the training
 * streams so `drawStream` consumes it unchanged. Distinct scopes never share a
 * stream: prologue openings, baseline play, learner sampling, and shadow
 * teacher probes are independent randomness domains by construction.
 */
export function deriveLadderStream(
  scope: string,
  side: "w" | "b",
  purpose: LadderStreamPurpose,
): StreamState {
  if (typeof scope !== "string" || scope.length < 1 || scope.length > 256) {
    throw new Error("Ladder stream: SCOPE");
  }
  const bytes = createHash("sha256")
    .update(JSON.stringify([LADDER_STREAM_VERSION, scope, side, purpose]))
    .digest();
  const root = bytes.readUInt32BE(0);
  return streamStateShape.parse({ status: "active", root, state: root, drawCount: 0 });
}

/** Deterministic percentile-bootstrap generator for rating confidence intervals. */
export function bootstrapRng(): () => number {
  return mulberry32(LADDER_BOOTSTRAP_SEED);
}
