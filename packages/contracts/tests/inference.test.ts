// SPEC: _spec/policy-io.puml
import { describe, expect, test } from "bun:test";
import { decodeScoreResponse, decodeScoreResponseFor, encodeScoreRequest, encodeScoreRequestChecked } from "../src";
import type { ScoreRequest } from "../src";
import { scoreRequestShape } from "../src/inference";
import layout from "../../../schemas/feature-layout.json";

const request = (): ScoreRequest => ({
  version: "chess-coach.inference.v2", featureVersion: layout.version, requestId: "fixture-1", modelId: "a".repeat(64), rows: 1, values: Array(layout.dimension).fill(0),
});

describe("numeric inference contract", () => {
  test("serializes ordinary finite F64 JSON values and normalizes negative zero", () => {
    const input = { ...request(), values: [-0, Number.MIN_VALUE, 1 / 3, ...Array(layout.dimension - 3).fill(1_000_000)] };
    const output = JSON.parse(encodeScoreRequest(input));
    expect(Object.is(output.values[0], -0)).toBe(false);
    expect(output.values.slice(1, 3)).toEqual([Number.MIN_VALUE, 1 / 3]);
  });

  test.each([0, 514])("rejects row count %i", rows => {
    expect(() => encodeScoreRequest({ ...request(), rows })).toThrow();
  });

  test.each([NaN, Infinity, -Infinity, -1_000_001, 1_000_001])("rejects feature %s", value => {
    expect(() => encodeScoreRequest({ ...request(), values: [value, ...Array(layout.dimension - 1).fill(0)] })).toThrow();
  });

  test("rejects wrong dimensions and malformed identifiers", () => {
    expect(() => encodeScoreRequest({ ...request(), values: Array(layout.dimension - 1).fill(0) })).toThrow();
    expect(() => encodeScoreRequest({ ...request(), featureVersion: "legacy" })).toThrow();
    expect(() => encodeScoreRequest({ ...request(), modelId: "legacy-model" })).toThrow();
    expect(() => encodeScoreRequest({ ...request(), requestId: "bad id" })).toThrow();
  });

  test("accepts maximum candidate count", () => {
    expect(JSON.parse(encodeScoreRequest({ ...request(), rows: 513, values: Array(513 * layout.dimension).fill(0) })).rows).toBe(513);
  });

  test("requires response identities and row count to match", () => {
    const input = request();
    const base = { version: input.version, featureVersion: input.featureVersion, requestId: input.requestId, modelId: input.modelId, logits: [0] };
    expect(decodeScoreResponse(JSON.stringify(base), input).logits).toEqual([0]);
    for (const change of [
      { modelId: "b".repeat(64) }, { requestId: "other" }, { logits: [0, 0] }, { logits: [null] }, { hiddenState: {} },
    ]) expect(() => decodeScoreResponse(JSON.stringify({ ...base, ...change }), input)).toThrow();
  });

  test("the fast request path and the zod schema accept and reject identically", () => {
    const input = request();
    // Identical bytes for a valid request, with canonical key order whatever
    // order the caller built the object in.
    expect(encodeScoreRequest(input)).toBe(JSON.stringify(scoreRequestShape.parse(input)));
    const reordered = {
      values: input.values, rows: input.rows, modelId: input.modelId,
      requestId: input.requestId, featureVersion: input.featureVersion, version: input.version,
    } as ScoreRequest;
    expect(encodeScoreRequest(reordered)).toBe(encodeScoreRequest(input));
    // Negative zero stays valid on both paths (JSON normalizes it).
    expect(encodeScoreRequest({ ...input, values: [-0, ...input.values.slice(1)] })).toBe(encodeScoreRequest(input));
    for (const mutate of [
      (v: ScoreRequest): ScoreRequest => ({ ...v, rows: 0 }),
      (v: ScoreRequest): ScoreRequest => ({ ...v, rows: 514, values: Array(514 * layout.dimension).fill(0) }),
      (v: ScoreRequest): ScoreRequest => ({ ...v, values: v.values.slice(0, -1) }),
      (v: ScoreRequest): ScoreRequest => ({ ...v, values: [NaN, ...v.values.slice(1)] }),
      (v: ScoreRequest): ScoreRequest => ({ ...v, values: [Infinity, ...v.values.slice(1)] }),
      (v: ScoreRequest): ScoreRequest => ({ ...v, values: [-1_000_001, ...v.values.slice(1)] }),
      (v: ScoreRequest): ScoreRequest => ({ ...v, values: ["0", ...v.values.slice(1)] } as unknown as ScoreRequest),
      (v: ScoreRequest): ScoreRequest => ({ ...v, requestId: "bad id" }),
      (v: ScoreRequest): ScoreRequest => ({ ...v, version: "chess-coach.inference.v1" as unknown as ScoreRequest["version"] }),
      (v: ScoreRequest): ScoreRequest => ({ ...v, featureVersion: "chess-coach.features.v1" as unknown as ScoreRequest["featureVersion"] }),
      (v: ScoreRequest): ScoreRequest => ({ ...v, extra: 1 } as unknown as ScoreRequest),
    ]) {
      const mutated = mutate(input);
      expect(() => encodeScoreRequest(mutated)).toThrow();
      expect(() => scoreRequestShape.parse(mutated)).toThrow();
    }
  });

  test("the checked pair validates once and the identity decode rejects mismatches", () => {
    const input = request();
    const encoded = encodeScoreRequestChecked(input);
    expect(encoded.json).toBe(encodeScoreRequest(input));
    expect(encoded.identity).toEqual({
      version: input.version, featureVersion: input.featureVersion,
      requestId: input.requestId, modelId: input.modelId, rows: input.rows,
    });
    const base = { version: input.version, featureVersion: input.featureVersion, requestId: input.requestId, modelId: input.modelId, logits: [0] };
    expect(decodeScoreResponseFor(JSON.stringify(base), encoded.identity).logits).toEqual([0]);
    for (const change of [
      { requestId: "other" }, { modelId: "b".repeat(64) }, { logits: [0, 0] },
      { version: "chess-coach.inference.v1" }, { featureVersion: "chess-coach.features.v1" },
    ]) expect(() => decodeScoreResponseFor(JSON.stringify({ ...base, ...change }), encoded.identity)).toThrow();
  });
});
