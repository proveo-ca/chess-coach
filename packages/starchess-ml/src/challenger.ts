// SPEC: _spec/ml-blind-trial.puml, _spec/ml-webgpu-policy.puml, _spec/ml-expanded-learning.puml
import { calibratedValue, VALUE_PARAMS, VALUE_VERSION } from "./calibrated";
import { expandedPolicy } from "./expanded";
import artifact from "./frozen-model.json";
import { decodeFrozenWeights, loadFrozenModel } from "./model";
import { opponentModel } from "./opponent";
import { createPolicyProposer } from "./policy";
import { PARAMS, SEQUENCE_VERSION } from "./sequence";
import { TUTORIAL_PLANNING_PROFILE } from "./tactics";

async function digest(value: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, "0")).join("");
}

export async function loadChallenger(raw: string, expected: string) {
  if (raw.length > 1024 * 1024 || !/^[0-9a-f]{64}$/.test(expected)) throw new Error("Invalid trial configuration");
  const data = JSON.parse(raw);
  if (data?.variant === "expanded-v2") {
    const model = await expandedPolicy(data);
    if (expected !== model.modelId) throw new Error("Expanded checkpoint does not match Arena");
    return model;
  }
  const { sequence, value, variant = "combined" } = data;
  const frozen = loadFrozenModel();
  if (variant === "expanded") {
    const modelId = await digest(["starchess.expanded.v1", frozen.modelId, TUTORIAL_PLANNING_PROFILE]);
    if (modelId !== expected || Object.keys(data).length !== 1) throw new Error("Expanded policy does not match Arena");
    return { ...frozen, modelId, expanded: true,
      propose: createPolicyProposer(decodeFrozenWeights(artifact), undefined, { expanded: true }) };
  }
  if (!["combined", "refit-combined", "reply", "value", "refit-value"].includes(variant))
    throw new Error("Invalid trial variant");
  if (sequence?.version !== SEQUENCE_VERSION || sequence.split !== "train" ||
    typeof sequence.source !== "string" || !/^[0-9a-f]{64}$/.test(sequence.source) ||
    !Array.isArray(sequence.params) || sequence.params.length !== PARAMS || !sequence.params.every(Number.isFinite) ||
    !Array.isArray(value) || value.length !== VALUE_PARAMS || !value.every(Number.isFinite))
    throw new Error("Invalid trial parameters");
  const { version, source, split, params } = sequence;
  const sequenceId = await digest({ version, source, split, params });
  const valueId = await digest([VALUE_VERSION, value]);
  const fullId = await digest(["starchess.challenger.v1", frozen.modelId, sequenceId, valueId, TUTORIAL_PLANNING_PROFILE]);
  const onlyValue = variant === "value" || variant === "refit-value";
  const modelId = variant === "reply" ? await digest([fullId, "policy"]) :
    onlyValue ? await digest([fullId, "value"]) : fullId;
  if (modelId !== expected) throw new Error("Challenger does not match Arena");
  return { modelId, propose: frozen.propose, expanded: false,
    predict: onlyValue ? undefined : opponentModel(Float64Array.from(params)),
    evaluate: variant === "reply" ? frozen.evaluate : calibratedValue(value, frozen.evaluate) };
}
