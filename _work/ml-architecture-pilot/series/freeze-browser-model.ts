// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { FEATURE_VERSION } from "../../../packages/policy/src";
import { select } from "../search";
import { recordedPlanCorpus } from "./browser-model-fixtures";
import { prepareDistilled } from "./search-distillation";

const qualified = (await Bun.file(new URL("receipts/stockfish-gate-z74KtQ/predeclaration.json", import.meta.url)).json()).learned;
const destination = new URL("../../../packages/starchess-ml/src/frozen-model.json", import.meta.url);
const args = Bun.argv.slice(2);
assert(args.length === 0 || (args.length === 1 && args[0] === "--check"), "Pass --check to verify the checked-in artifact");

const learned = await prepareDistilled();
assert.equal(learned.modelId, qualified.modelId);
assert.equal(learned.evidence.policyId, qualified.policyId);
assert.equal(learned.evidence.valueId, qualified.valueId);

const { stateWeights, actionWeights, output, bias } = learned.policyWeights;
const vectors = [stateWeights, actionWeights, output, bias];
const bytes = new Uint8Array(vectors.reduce((length, vector) => length + vector.length * 8, 0));
const view = new DataView(bytes.buffer);
let offset = 0;
for (const vector of vectors) {
  for (const weight of vector) {
    view.setFloat64(offset, weight, true);
    offset += 8;
  }
}
const artifact = {
  version: "starchess.frozen-adjutant.v1",
  featureVersion: FEATURE_VERSION,
  modelId: learned.modelId,
  policyId: learned.evidence.policyId,
  valueId: learned.evidence.valueId,
  policyF64leDeflate: Buffer.from(Bun.deflateSync(bytes)).toString("base64"),
  valueCoefficients: learned.valueCoefficients,
};
const json = JSON.stringify(artifact, null, 2) + "\n";
if (args[0] === "--check") {
  const digest = (text: string) => createHash("sha256").update(text).digest("hex");
  assert.equal(digest(await Bun.file(destination).text()), digest(json), "Frozen model artifact differs");
} else {
  mkdirSync(fileURLToPath(new URL(".", destination)), { recursive: true });
  await Bun.write(destination, json);
}
const parity = recordedPlanCorpus((snapshot, context) => select(snapshot, context, learned).selected);
console.log(JSON.stringify({ ...qualified, bytes: json.length, ...parity }, null, 2));
