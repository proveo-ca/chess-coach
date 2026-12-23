// SPEC: _spec/learning-runtime.puml
import { describe, expect, test } from "bun:test";
import { encodeLearningRequest, learningRequestShape } from "../src/learning-channel";
import type { LearningRequest } from "../src/learning-channel";
import layout from "../../../schemas/feature-layout.json";

const request = (rows = 1): LearningRequest["command"] extends never ? never : {
  kind: "score"; request: {
    version: "chess-coach.inference.v2"; featureVersion: string; requestId: string;
    modelId: string; rows: number; values: number[];
  };
} => ({
  kind: "score",
  request: {
    version: "chess-coach.inference.v2",
    featureVersion: layout.version,
    requestId: "parity-frame",
    modelId: "a".repeat(64),
    rows,
    values: Array(rows * layout.dimension).fill(0),
  },
});

const frame = (command: LearningRequest["command"]): LearningRequest => ({
  version: "chess-coach.learning-channel.v1",
  sessionId: "parity:learner",
  ordinal: 0,
  modelId: "a".repeat(64),
  command,
});

describe("learning channel frame encoding", () => {
  test("the fast encoder and the zod schema accept and reject identically", () => {
    // Valid frames: identical bytes with canonical key order.
    for (const command of [
      { kind: "begin", baseline: 0 } as const,
      { kind: "finish", returnValue: 1 } as const,
      { kind: "close" } as const,
      request(),
      { ...request(), kind: "acknowledge", selected: 0, journalDigest: "c".repeat(64) } as const,
    ]) {
      const value = frame(command);
      expect(encodeLearningRequest(value)).toBe(JSON.stringify(learningRequestShape.parse(value)));
    }
    for (const mutate of [
      (v: LearningRequest): LearningRequest => ({ ...v, ordinal: 256 }),
      (v: LearningRequest): LearningRequest => ({ ...v, sessionId: "bad id" }),
      (v: LearningRequest): LearningRequest => ({ ...v, extra: 1 } as unknown as LearningRequest),
      (v: LearningRequest): LearningRequest => ({ ...v, command: { kind: "begin", baseline: 1.5 } }),
      (v: LearningRequest): LearningRequest => ({ ...v, command: { kind: "finish", returnValue: 2 } as never }),
      (v: LearningRequest): LearningRequest => ({ ...v, command: { ...request(), kind: "acknowledge", selected: 512, journalDigest: "c".repeat(64) } as never }),
      (v: LearningRequest): LearningRequest => ({ ...v, command: { ...request(), kind: "acknowledge", selected: 0, journalDigest: "nothex" } as never }),
      (v: LearningRequest): LearningRequest => ({ ...v, command: { ...request(), request: { ...request().request, values: request().request.values.slice(0, -1) } } }),
      (v: LearningRequest): LearningRequest => ({ ...v, command: { ...request(), request: { ...request().request, values: [NaN, ...request().request.values.slice(1)] } } }),
      (v: LearningRequest): LearningRequest => ({ ...v, command: { ...request(), request: { ...request().request, version: "chess-coach.inference.v1" as never } } }),
      (v: LearningRequest): LearningRequest => ({ ...v, command: { kind: "unknown" } as never }),
    ]) {
      const mutated = mutate(frame(request()));
      expect(() => encodeLearningRequest(mutated)).toThrow();
      expect(() => learningRequestShape.parse(mutated)).toThrow();
    }
  });

  test("a full-candidate frame validates in milliseconds, not seconds", () => {
    const value = frame(request(512));
    const started = performance.now();
    encodeLearningRequest(value);
    const elapsed = performance.now() - started;
    expect(elapsed).toBeLessThan(500);
  }, 30_000);
});
