// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { decodeObservation } from "@chess-coach/contracts";
import { createCanonicalGame, mapToPlacement, placementToMap } from "@chess-coach/starchess-core/engine";
import { recordedPlanCorpus } from "../../../_work/ml-architecture-pilot/series/browser-model-fixtures";
import artifact from "../src/frozen-model.json";
import { FROZEN_MODEL_ID, loadFrozenModel, observeMlParent, planMl, type MlPlanningContext } from "../src";
import { decodeFrozenWeights } from "../src/model";
import { replyScenarios } from "../src/search";

test("the bundled Float64 vectors match the qualified model byte for byte", () => {
  const { stateWeights, actionWeights, output, bias } = decodeFrozenWeights(artifact);
  const hash = createHash("sha256");
  for (const vector of [stateWeights, actionWeights, output, bias]) {
    const bytes = new Uint8Array(vector.length * Float64Array.BYTES_PER_ELEMENT);
    const view = new DataView(bytes.buffer);
    for (const [index, value] of vector.entries()) view.setFloat64(index * Float64Array.BYTES_PER_ELEMENT, value, true);
    hash.update(bytes);
  }
  expect(hash.digest("hex")).toBe("3156954bfca1f8f21ba87392c1eea6abcc5110692b46cb80d04d02f8e3eacaf3");
  expect(createHash("sha256").update(JSON.stringify(artifact.valueCoefficients)).digest("hex"))
    .toBe("4bfe54fab9b9b78362287c035f06928f14a8561242bc23c2ee94e1ce754f9222");
  expect(loadFrozenModel().modelId).toBe(FROZEN_MODEL_ID);
});

test("the shipped planner reproduces the Phase 4 decision corpus in both colors", () => {
  const model = loadFrozenModel();
  expect(recordedPlanCorpus((snapshot, context) => planMl(snapshot, context, model))).toEqual({
    plansChecked: 64,
    planDigest: "81cdb11fe839202a6e27d4dcca07f489e2431e4abecf5eb17bced9365ee30f27",
  });
}, 15_000);

test("snapshot-only ML observations preserve hidden enemy placement and resource privacy", () => {
  const { snapshot } = createCanonicalGame();
  const context: MlPlanningContext = { side: "w", bank: snapshot.stored! };
  const original = observeMlParent(snapshot, context);
  expect(decodeObservation(original).cells.find(cell => cell.square === "h8")?.visibility).toBe("unknown");
  const board = placementToMap(snapshot.placement);
  board.set("h8", { color: "b", type: "q" });
  const changed = {
    ...snapshot,
    placement: mapToPlacement(board),
    gas: { ...snapshot.gas, b: 0 },
    ccLives: { ...snapshot.ccLives, b: 1 },
  };
  expect(observeMlParent(changed, { ...context, bank: { ...context.bank, b: 12 } })).toBe(original);
  expect(replyScenarios(changed, context)).toEqual(replyScenarios(snapshot, context));
});

test("incompatible or damaged weight data cannot be used for inference", () => {
  expect(() => decodeFrozenWeights({ ...artifact, featureVersion: "candidate" })).toThrow("identity");
  expect(() => decodeFrozenWeights({ ...artifact, valueCoefficients: [] })).toThrow("coefficients");
  expect(() => decodeFrozenWeights({ ...artifact, policyF64leDeflate: "AA==" })).toThrow();
});
