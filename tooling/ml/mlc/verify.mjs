// SPEC: _spec/ml-mlc-provisioning.puml
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [, , directory, inputs, mode] = process.argv;
const files = new Set();
function artifact(name) {
  assert(/^[a-zA-Z0-9_.-]+$/.test(name), "invalid artifact path");
  const path = join(directory, name);
  const stat = lstatSync(path);
  assert(stat.isFile() && stat.size > 0, `missing or empty ${name}`);
  files.add(name);
  return path;
}

const config = JSON.parse(readFileSync(artifact("mlc-chat-config.json"), "utf8"));
assert(config.model_type === "gemma3_text" && config.quantization === "q0f32"
  && config.context_window_size === 2048 && config.prefill_chunk_size === 2048
  && config.model_config?.max_batch_size === 1, "expected the Gemma 3 q0f32 reference configuration");
assert(config.tokenizer_files.includes("tokenizer.json"), "missing tokenizer");
for (const name of config.tokenizer_files) artifact(name);
const wasm = readFileSync(artifact("gemma-3-270m-q0f32-webgpu.wasm"));
const exports = WebAssembly.Module.exports(new WebAssembly.Module(wasm));
assert(exports.some(entry => entry.name === "TVMFFIFunctionGetGlobal"), "missing TVM runtime");

const { metadata, records } = JSON.parse(readFileSync(artifact("tensor-cache.json"), "utf8"));
assert.equal(records.length, 7, "unexpected shard count");
const names = new Set();
const sha256 = {};
let bytes = 0;
for (const [i, shard] of records.entries()) {
  assert.equal(shard.dataPath, `params_shard_${i}.bin`);
  const path = artifact(shard.dataPath);
  assert.equal(lstatSync(path).size, shard.nbytes, "truncated weight shard");
  const digest = createHash("md5");
  const sha = createHash("sha256");
  for await (const chunk of createReadStream(path)) {
    digest.update(chunk);
    sha.update(chunk);
  }
  assert.equal(digest.digest("hex"), shard.md5sum, "weight checksum mismatch");
  sha256[shard.dataPath] = sha.digest("hex");
  let offset = 0;
  for (const tensor of shard.records) {
    assert(!names.has(tensor.name) && tensor.nbytes > 0 && tensor.byteOffset === offset, "invalid tensor");
    names.add(tensor.name);
    offset += tensor.nbytes;
  }
  assert.equal(offset, shard.nbytes);
  bytes += offset;
}
assert.equal(names.size, metadata.ParamSize);
assert.equal(2 * bytes, metadata.ParamBytes);
assert.equal(names.size, 218);
assert.equal(bytes, 536196352);
for (const name of files) {
  if (Object.hasOwn(sha256, name)) continue;
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(join(directory, name))) digest.update(chunk);
  sha256[name] = digest.digest("hex");
}
const report = { inputs, sha256 };
if (mode === "--record") {
  writeFileSync(join(directory, "build.json"), JSON.stringify(report, null, 2) + "\n");
} else {
  assert.deepEqual(JSON.parse(readFileSync(artifact("build.json"), "utf8")), report, "cached output differs from build");
}
console.log(`Verified ${names.size} tensors, ${records.length} shards (${bytes} bytes), ${wasm.length} WASM bytes.`);
