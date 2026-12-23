// SPEC: _spec/ml-expanded-learning.puml, _spec/ml-webgpu-policy.puml
import { FEATURE_VERSION } from "@chess-coach/policy";
import artifact from "./frozen-model.json";
import { decodeFrozenWeights, decodePolicyBytes, loadFrozenModel } from "./model";
import { ADAPTIVE_SEARCH, createPolicyProposer, SEARCH_SLOTS } from "./policy";
import { EXPANDED_PROPOSAL_COUNT } from "./proposals";
import { TUTORIAL_PLANNING_PROFILE } from "./tactics";

export const trainedArms = ["human", "teacher", "curriculum", "combined"] as const;
export type TrainedArm = typeof trainedArms[number];
export type Arm = TrainedArm | "adaptive" | "full";
export type ExpandedCheckpoint = {
  variant: "expanded-v2"; arm: Arm; training: string; weights: string;
};

async function sha(bytes: Uint8Array<ArrayBuffer>) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, "0")).join("");
}

export async function expandedPolicy(data: ExpandedCheckpoint) {
  const { variant, arm, training, weights } = data;
  if (variant !== "expanded-v2" || Object.keys(data).length !== 4 ||
      ![...trainedArms, "adaptive", "full"].includes(arm) || typeof training !== "string" ||
      !/^[a-f0-9]{64}$/.test(training) || typeof weights !== "string" ||
      (arm === "adaptive" ? weights !== "" : weights.length !== 908632)) throw new Error("Invalid expanded checkpoint");
  const bytes = Uint8Array.from(atob(weights), x => x.charCodeAt(0));
  const policyWeights = arm === "adaptive" ? decodeFrozenWeights(artifact) : decodePolicyBytes(bytes);
  const adaptive = arm === "adaptive" || arm === "full";
  const base = loadFrozenModel();
  const identity = [variant, base.modelId, FEATURE_VERSION, EXPANDED_PROPOSAL_COUNT,
    TUTORIAL_PLANNING_PROFILE, adaptive ? ADAPTIVE_SEARCH : SEARCH_SLOTS, arm,
    [training, arm === "adaptive" ? artifact.policyId : await sha(bytes)]];
  const modelId = await sha(new TextEncoder().encode(JSON.stringify(identity)));
  return { ...base, modelId, expanded: true, adaptive, policyWeights,
    propose: createPolicyProposer(policyWeights, undefined, { expanded: true, adaptive }) };
}
