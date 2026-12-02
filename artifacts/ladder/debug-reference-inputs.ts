// SPEC: _spec/runtime-protocol.puml
// One-shot diagnostic: build the six reference bundles from the provisioned
// pinned worktree and print every input that differs from the retained
// reference-prep-2 receipt (path, bytes, or digest). Read-only.
import { mkdtempSync } from "node:fs";
import { buildReferenceBundles } from "../../tooling/build-reference";

const source = process.env.CHESS_COACH_REFERENCE_ROOT;
if (!source) throw new Error("CHESS_COACH_REFERENCE_ROOT required");
const output = `${mkdtempSync("/tmp/opencode/reference-debug-")}/out`;
const outputs = buildReferenceBundles(source, output);
const retained = await Bun.file("artifacts/training-functional/reference-prep-2/selected-reference.json").json();
const retainedKeys = new Set<string>();
let retainedCount = 0;
for (const item of retained.inventory) {
  for (const input of item.inputs) {
    retainedCount += 1;
    retainedKeys.add(`${input.path}|${input.byteLength}|${input.sha256}`);
  }
}
let currentCount = 0;
const missing: string[] = [];
for (const item of outputs) {
  for (const input of item.inputs) {
    currentCount += 1;
    const key = `${input.path}|${input.byteLength}|${input.sha256}`;
    if (!retainedKeys.has(key)) missing.push(JSON.stringify(input));
  }
}
console.log(`retainedInputs=${retainedCount} currentInputs=${currentCount}`);
for (const entry of missing) console.log("DELTA:", entry);
