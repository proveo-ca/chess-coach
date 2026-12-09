// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { FEATURE_VERSION } from "../../../packages/policy/src";
import { select } from "../../../packages/starchess-ml/src/search";
import { FROZEN_PLAN_CORPUS, recordedPlanCorpus } from "./browser-model-fixtures";
import { prepareDistilled, QUALIFIED_MODEL } from "./search-distillation";

const destination = new URL("../../../packages/starchess-ml/src/frozen-model.json", import.meta.url);
const args = Bun.argv.slice(2);
assert(args.length === 0 || (args.length === 1 && args[0] === "--check"), "Pass --check to verify the checked-in artifact");

const learned = await prepareDistilled();
const parity = recordedPlanCorpus((snapshot, context) => select(snapshot, context, learned).selected);
assert.deepEqual(parity, FROZEN_PLAN_CORPUS, "Frozen model decisions changed");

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
  ...QUALIFIED_MODEL,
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
console.log(JSON.stringify({ ...QUALIFIED_MODEL, bytes: json.length, ...parity }, null, 2));
