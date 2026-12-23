// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml, _spec/ml-architecture-series.puml, _spec/ml-expanded-learning.puml
import { FEATURE_VERSION, FEATURES, STATE_FEATURES } from "@chess-coach/policy";
import { inflateSync } from "fflate";
import artifact from "./frozen-model.json";
import { createPolicyProposer } from "./policy";
import { HIDDEN, type RankerWeights } from "./ranker";
import type { SearchEvaluator, SearchProposer } from "./search";
import { createValueEvaluator, VALUE_FEATURES } from "./value";

export const FROZEN_MODEL_ID = "dec3187087734463557ebec0d274a7295d0c5d67e597f8aed2edb0affa64fe13";

export type FrozenMlModel = Readonly<{
  modelId: string;
  expanded?: boolean;
  adaptive?: boolean;
  policyWeights?: RankerWeights;
  propose: SearchProposer;
  evaluate: SearchEvaluator;
}>;

const stateSize = STATE_FEATURES * HIDDEN;
const actionSize = (FEATURES - STATE_FEATURES) * HIDDEN;
const byteLength = (stateSize + actionSize + HIDDEN * 2) * Float64Array.BYTES_PER_ELEMENT;

export function decodeFrozenWeights(input: typeof artifact): RankerWeights {
  if (input.version !== "starchess.frozen-adjutant.v1" ||
      input.featureVersion !== FEATURE_VERSION || input.modelId !== FROZEN_MODEL_ID ||
      input.policyId !== "4d6b6d1ed1058c83902ba981cc0539892e4545be0e82bd4ecfc41075fe948f90" ||
      input.valueId !== "08c95d7ec9bf0b7f0fd6688360ec7d3d0355eff64d863342c1f9c1453deea1e6") {
    throw new Error("Invalid frozen ML model identity");
  }
  if (input.valueCoefficients.length !== VALUE_FEATURES.length || !input.valueCoefficients.every(Number.isFinite)) {
    throw new Error("Invalid frozen ML value coefficients");
  }
  return decodePolicyBytes(inflateSync(Uint8Array.from(atob(input.policyF64leDeflate), byte => byte.charCodeAt(0))));
}

export function decodePolicyBytes(bytes: Uint8Array): RankerWeights {
  if (bytes.byteLength !== byteLength) throw new Error("Invalid frozen ML policy size");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  const vector = (length: number): Float64Array => {
    const values = new Float64Array(length);
    for (let index = 0; index < length; index++) {
      values[index] = view.getFloat64(offset, true);
      offset += Float64Array.BYTES_PER_ELEMENT;
    }
    if (!values.every(Number.isFinite)) throw new Error("Invalid frozen ML policy weight");
    return values;
  };
  return { stateWeights: vector(stateSize), actionWeights: vector(actionSize), output: vector(HIDDEN), bias: vector(HIDDEN) };
}

let frozenModel: FrozenMlModel | undefined;

export function loadFrozenModel(): FrozenMlModel {
  frozenModel ??= Object.freeze({
    modelId: FROZEN_MODEL_ID,
    propose: createPolicyProposer(decodeFrozenWeights(artifact)),
    evaluate: createValueEvaluator(artifact.valueCoefficients),
  });
  return frozenModel;
}
