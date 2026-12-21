// SPEC: _spec/ml-blind-trial.puml
import { calibratedValue, VALUE_PARAMS, VALUE_VERSION } from "./calibrated";
import { loadFrozenModel } from "./model";
import { opponentModel } from "./opponent";
import { PARAMS, SEQUENCE_VERSION } from "./sequence";
import { TUTORIAL_PLANNING_PROFILE } from "./tactics";

async function digest(value: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, "0")).join("");
}

export async function loadChallenger(raw: string, expected: string) {
  if (raw.length > 1024 * 1024 || !/^[0-9a-f]{64}$/.test(expected)) throw new Error("Invalid trial configuration");
  const { sequence, value } = JSON.parse(raw);
  if (sequence?.version !== SEQUENCE_VERSION || sequence.split !== "train" ||
    typeof sequence.source !== "string" || !/^[0-9a-f]{64}$/.test(sequence.source) ||
    !Array.isArray(sequence.params) || sequence.params.length !== PARAMS || !sequence.params.every(Number.isFinite) ||
    !Array.isArray(value) || value.length !== VALUE_PARAMS || !value.every(Number.isFinite))
    throw new Error("Invalid trial parameters");
  const { version, source, split, params } = sequence;
  const sequenceId = await digest({ version, source, split, params });
  const valueId = await digest([VALUE_VERSION, value]);
  const frozen = loadFrozenModel();
  const modelId = await digest(["starchess.challenger.v1", frozen.modelId, sequenceId, valueId, TUTORIAL_PLANNING_PROFILE]);
  if (modelId !== expected) throw new Error("Challenger does not match Arena");
  return { modelId, propose: frozen.propose, predict: opponentModel(Float64Array.from(params)),
    evaluate: calibratedValue(value, frozen.evaluate) };
}
