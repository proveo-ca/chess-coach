// SPEC: _spec/policy-io.puml
import { z } from "zod";
import layout from "../../../schemas/feature-layout.json";

export const MAX_INFERENCE_BYTES = 8 * 1024 * 1024;
/** v2: one injected teacher-plan row may join the 512 enumerated candidates. */
export const MAX_INFERENCE_ROWS = 513;
const version = z.literal("chess-coach.inference.v2");
const featureVersion = z.literal(layout.version);
const requestId = z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/);
const modelId = z.string().regex(/^[a-f0-9]{64}$/);
const request = z.strictObject({
  version, featureVersion, requestId, modelId,
  rows: z.int().min(1).max(MAX_INFERENCE_ROWS),
  values: z.array(z.number().min(-1_000_000).max(1_000_000)).min(layout.dimension).max(MAX_INFERENCE_ROWS * layout.dimension).readonly(),
}).readonly().refine(value => value.values.length === value.rows * layout.dimension, { message: "Feature dimension mismatch" });
const response = z.strictObject({ version, featureVersion, requestId, modelId, logits: z.array(z.number()).min(1).max(MAX_INFERENCE_ROWS).readonly() }).readonly();
export { request as scoreRequestShape, response as scoreResponseShape };

export type ScoreRequest = z.infer<typeof request>;
export type ScoreResponse = z.infer<typeof response>;
/** Identity fields of an already-validated request — the response-side trust handle. */
export type ScoreRequestIdentity = Pick<ScoreRequest, "version" | "featureVersion" | "requestId" | "modelId" | "rows">;

const requestHeader = z.strictObject({
  version, featureVersion, requestId, modelId,
  rows: z.int().min(1).max(MAX_INFERENCE_ROWS),
}).readonly();
const REQUEST_KEYS = ["version", "featureVersion", "requestId", "modelId", "rows", "values"] as const;
const NUMBER_BOUND = 1_000_000;

/**
 * Fast request validation with `scoreRequestShape`-identical semantics: the
 * header stays zod-validated; the 1..513 x dimension values array takes a
 * tight finite/bounds loop instead of a per-element zod pass — a
 * full-candidate ML window paid ~1.4s for that alone, and the response side
 * paid it again re-parsing the request. Parity with the zod schema is
 * test-pinned; the schema stays the canonical contract.
 */
const validateRequestFast = (value: unknown): ScoreRequest => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new TypeError("Invalid score request");
  const record = value as Record<string, unknown>;
  let present = 0;
  for (const key of REQUEST_KEYS) {
    if (!(key in record)) throw new Error("Invalid score request: missing key");
    present += 1;
  }
  if (Object.keys(record).length !== present) throw new Error("Invalid score request: unknown key");
  const header = requestHeader.parse({
    version: record.version, featureVersion: record.featureVersion,
    requestId: record.requestId, modelId: record.modelId, rows: record.rows,
  });
  const values = record.values;
  if (!Array.isArray(values) || values.length !== header.rows * layout.dimension) {
    throw new Error("Feature dimension mismatch");
  }
  for (let index = 0; index < values.length; index += 1) {
    const entry = values[index]!;
    if (typeof entry !== "number" || !Number.isFinite(entry) || entry < -NUMBER_BOUND || entry > NUMBER_BOUND) {
      throw new RangeError("Feature value out of range");
    }
  }
  return { version: header.version, featureVersion: header.featureVersion, requestId: header.requestId, modelId: header.modelId, rows: header.rows, values: values as readonly number[] };
};

const encodeJson = (checked: ScoreRequest): string => {
  const json = JSON.stringify(checked);
  if (new TextEncoder().encode(json).byteLength > MAX_INFERENCE_BYTES) throw new RangeError("Inference message exceeds byte limit");
  return json;
};

export function encodeScoreRequest(value: ScoreRequest): string {
  return encodeJson(validateRequestFast(value));
}

/** Fast ScoreRequest validation, exported for the learning-channel frame encoder. */
export const validateScoreRequest = validateRequestFast;

export type EncodedScoreRequest = { json: string; identity: ScoreRequestIdentity };

/** One validation pass producing the wire bytes and the response-side identity handle. */
export function encodeScoreRequestChecked(value: ScoreRequest): EncodedScoreRequest {
  const checked = validateRequestFast(value);
  return {
    json: encodeJson(checked),
    identity: { version: checked.version, featureVersion: checked.featureVersion, requestId: checked.requestId, modelId: checked.modelId, rows: checked.rows },
  };
}

/** Response decode against an `encodeScoreRequestChecked` identity — no second full request parse. */
export function decodeScoreResponseFor(json: string, identity: ScoreRequestIdentity): ScoreResponse {
  if (json.length > MAX_INFERENCE_BYTES || new TextEncoder().encode(json).byteLength > MAX_INFERENCE_BYTES) throw new RangeError("Inference response exceeds byte limit");
  const result = response.parse(JSON.parse(json));
  if (result.version !== identity.version || result.featureVersion !== identity.featureVersion ||
    result.requestId !== identity.requestId || result.modelId !== identity.modelId ||
    result.logits.length !== identity.rows) {
    throw new Error("Inference response does not match request");
  }
  return result;
}

export function decodeScoreResponse(json: string, expected: ScoreRequest): ScoreResponse {
  if (json.length > MAX_INFERENCE_BYTES || new TextEncoder().encode(json).byteLength > MAX_INFERENCE_BYTES) throw new RangeError("Inference response exceeds byte limit");
  const checkedRequest = request.parse(expected);
  const result = response.parse(JSON.parse(json));
  if (result.requestId !== checkedRequest.requestId || result.modelId !== checkedRequest.modelId || result.logits.length !== checkedRequest.rows) {
    throw new Error("Inference response does not match request");
  }
  return result;
}
