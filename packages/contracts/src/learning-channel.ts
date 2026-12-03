// SPEC: _spec/learning-runtime.puml
import { z } from "zod";
import { MAX_INFERENCE_BYTES, scoreRequestShape, scoreResponseShape, validateScoreRequest } from "./inference";
import layout from "../../../schemas/feature-layout.json";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const modelConfigShape = z.strictObject({ version: z.literal("chess-coach.model-config.v1"), architecture: z.literal("mlp-relu-32"),
  featureVersion: z.literal(layout.version), inputFeatures: z.literal(layout.dimension), hiddenUnits: z.literal(32), recordSha256: digest });
const header = { version: z.literal("chess-coach.learning-channel.v1"), sessionId: z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/),
  ordinal: z.int().min(0).max(255), modelId: digest };
const command = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("begin"), baseline: z.number().min(-1).max(1) }),
  z.strictObject({ kind: z.literal("score"), request: scoreRequestShape }),
  z.strictObject({ kind: z.literal("acknowledge"), request: scoreRequestShape, selected: z.int().min(0).max(511), journalDigest: digest }),
  z.strictObject({ kind: z.literal("finish"), returnValue: z.union([z.literal(-1), z.literal(0), z.literal(1)]) }),
  z.strictObject({ kind: z.literal("close") }),
]);
const result = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("begun") }),
  z.strictObject({ kind: z.literal("scored"), response: scoreResponseShape }),
  z.strictObject({ kind: z.literal("acknowledged"), journalDigest: digest, sampledDecisions: z.int().min(1).max(64) }),
  z.strictObject({ kind: z.literal("diagnostic") }),
  z.strictObject({ kind: z.literal("proposed"), record: z.array(z.int().min(0).max(255)).min(1).max(1024 * 1024), config: modelConfigShape,
    sampledDecisions: z.int().min(1).max(64), objective: z.number(), nonzeroPolicyGradient: z.boolean(), parameterSha256: digest }),
  z.strictObject({ kind: z.literal("closed") }),
]);
export const learningRequestShape = z.strictObject({ ...header, command });
export const learningReplyShape = z.strictObject({ ...header, result });
export type LearningRequest = z.infer<typeof learningRequestShape>;
export type LearningReply = z.infer<typeof learningReplyShape>;
export function decodeLearningReply(json: string): LearningReply {
  if (json.length > MAX_INFERENCE_BYTES || new TextEncoder().encode(json).byteLength > MAX_INFERENCE_BYTES) throw new RangeError("Learning reply exceeds byte limit");
  return learningReplyShape.parse(JSON.parse(json));
}

const beginCommand = z.strictObject({ kind: z.literal("begin"), baseline: z.number().min(-1).max(1) });
const finishCommand = z.strictObject({ kind: z.literal("finish"), returnValue: z.union([z.literal(-1), z.literal(0), z.literal(1)]) });
const closeCommand = z.strictObject({ kind: z.literal("close") });
const acknowledgeFields = z.strictObject({ selected: z.int().min(0).max(511), journalDigest: digest });
const headerShape = z.strictObject(header);
const frameKeys = ["version", "sessionId", "ordinal", "modelId", "command"] as const;

/**
 * Fast learning-frame encoding with `learningRequestShape`-identical
 * semantics: the frame header and the small command fields stay zod-validated;
 * the 1..513-row request payload (every score and every acknowledge carries
 * one) takes the tight finite/bounds loop from `validateScoreRequest` instead
 * of a per-element zod pass — a full-candidate exchange paid ~1.4s for that
 * alone. Parity with the zod schema is test-pinned (incl. fuzz mutations);
 * the schema stays the canonical contract.
 */
export function encodeLearningRequest(value: LearningRequest): string {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("Learning request: FRAME");
  const record = value as Record<string, unknown>;
  for (const key of frameKeys) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) throw new Error("Learning request: FRAME_KEY");
  }
  if (Object.keys(record).length !== frameKeys.length) throw new Error("Learning request: FRAME_KEYS");
  const frame = headerShape.parse({ version: value.version, sessionId: value.sessionId, ordinal: value.ordinal, modelId: value.modelId });
  const command = value.command as Record<string, unknown>;
  if (command === null || typeof command !== "object" || Array.isArray(command)) throw new Error("Learning request: COMMAND");
  const encode = (checked: unknown): string => {
    const json = JSON.stringify({ ...frame, command: checked });
    if (new TextEncoder().encode(json).byteLength > MAX_INFERENCE_BYTES) throw new RangeError("Learning request exceeds byte limit");
    return json;
  };
  if (command.kind === "begin" || command.kind === "finish" || command.kind === "close") {
    return encode((command.kind === "begin" ? beginCommand : command.kind === "finish" ? finishCommand : closeCommand).parse(command));
  }
  if (command.kind === "score" || command.kind === "acknowledge") {
    if (Object.keys(command).length !== (command.kind === "score" ? 2 : 4)) throw new Error("Learning request: COMMAND_KEYS");
    const request = validateScoreRequest(command.request);
    if (command.kind === "score") return encode({ kind: "score", request });
    const fields = acknowledgeFields.parse({ selected: command.selected, journalDigest: command.journalDigest });
    return encode({ kind: "acknowledge", request, ...fields });
  }
  throw new Error("Learning request: COMMAND_KIND");
}
