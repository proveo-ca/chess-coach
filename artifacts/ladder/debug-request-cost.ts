// Bounded debug: measure the v2 inference adapter round-trip —
// `encodeScoreRequest` (fast path) and the response decode, identity pair vs
// the defensive re-parsing path (PLAN item 5 prerequisite).
import { performance } from "node:perf_hooks";
import {
  decodeScoreResponse,
  decodeScoreResponseFor,
  encodeScoreRequest,
  encodeScoreRequestChecked,
} from "../../packages/contracts/src/inference";
import { encodeFeatures, enumerateCandidates } from "../../packages/policy/src/index";
import { initializeGame, openGame } from "../../packages/contracts/src/game-session";

const opened = openGame(initializeGame());
const observationJson = JSON.stringify(opened.session.recipients.w.observation);
const enumerated = enumerateCandidates(observationJson).candidates;
const rows = enumerated.map((candidate) => JSON.stringify(candidate));

const injected = { ...enumerated[0]!, actions: enumerated[0]!.actions };
const measure = (candidateJsons: readonly string[], label: string): void => {
  const features = encodeFeatures(observationJson, candidateJsons);
  const request = {
    version: "chess-coach.inference.v2" as const,
    featureVersion: features.featureVersion,
    requestId: "cost-probe",
    modelId: "0".repeat(64),
    rows: features.rows,
    values: Array.from(features.values),
  };
  const json = (() => {
    const started = performance.now();
    const out = encodeScoreRequest(request);
    const encodeMs = performance.now() - started;
    process.stdout.write(`${label}: rows=${features.rows} values=${request.values.length} encodeMs=${encodeMs.toFixed(0)} bytes=${out.length}\n`);
    return out;
  })();
  const encoded = encodeScoreRequestChecked(request);
  const response = JSON.stringify({
    version: request.version, featureVersion: request.featureVersion,
    requestId: request.requestId, modelId: request.modelId,
    logits: Array(request.rows).fill(0),
  });
  const fastDecode = () => {
    const started = performance.now();
    decodeScoreResponseFor(response, encoded.identity);
    return performance.now() - started;
  };
  const defensiveDecode = () => {
    const started = performance.now();
    decodeScoreResponse(response, request);
    return performance.now() - started;
  };
  process.stdout.write(
    `${label}: identityDecodeMs=${fastDecode().toFixed(0)} defensiveDecodeMs=${defensiveDecode().toFixed(0)}\n`,
  );
  if (json.length > 8 * 1024 * 1024) process.stdout.write(`${label}: EXCEEDS MAX_INFERENCE_BYTES\n`);
};

measure(rows, "v2-512-enumerated");
measure([...rows, JSON.stringify(injected)], "v2-513-injected");
