// Bounded debug: measure `encodeScoreRequest` zod cost at observation v2
// (512 enumerated rows x 2660 features, plus one injected row at 513) —
// the deferred fast-path prerequisite (PLAN item 5).
import { performance } from "node:perf_hooks";
import { encodeScoreRequest } from "../../packages/contracts/src/inference";
import { encodeFeatures, enumerateCandidates } from "../../packages/policy/src/index";
import { initializeGame, openGame } from "../../packages/contracts/src/game-session";

const opened = openGame(initializeGame());
const observationJson = JSON.stringify(opened.session.recipients.w.observation);
const enumerated = enumerateCandidates(observationJson).candidates;
const rows = enumerated.map((candidate) => JSON.stringify(candidate));

// One synthetic 513th row: a duplicate of the last candidate re-keyed by a
// null promotion — identity is irrelevant for the cost measurement.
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
  const jsonBytes = (() => {
    const started = performance.now();
    const json = encodeScoreRequest(request);
    const ms = performance.now() - started;
    process.stdout.write(`${label}: rows=${features.rows} values=${request.values.length} encodeMs=${ms.toFixed(0)} bytes=${json.length}\n`);
    return json.length;
  })();
  if (jsonBytes > 8 * 1024 * 1024) process.stdout.write(`${label}: EXCEEDS MAX_INFERENCE_BYTES\n`);
};

measure(rows, "v2-512-enumerated");
measure([...rows, JSON.stringify(injected)], "v2-513-injected");
