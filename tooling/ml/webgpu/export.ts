// SPEC: _spec/ml-webgpu-policy.puml
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FEATURE_VERSION, FEATURES, STATE_FEATURES } from "../../../packages/policy/src";
import frozen from "../../../packages/starchess-ml/src/frozen-model.json";
import { decodeFrozenWeights, FROZEN_MODEL_ID } from "../../../packages/starchess-ml/src/model";
import { HIDDEN } from "../../../packages/starchess-ml/src/ranker";
import { policyBytes } from "../ranker";

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export function exportPolicy(source = frozen) {
  assert.deepEqual([FEATURES, STATE_FEATURES, HIDDEN], [2660, 2068, 32]);
  const input = policyBytes(decodeFrozenWeights(source));
  const original = hash(input);
  assert.equal(original, "3156954bfca1f8f21ba87392c1eea6abcc5110692b46cb80d04d02f8e3eacaf3");
  assert.equal(hash(Buffer.from(JSON.stringify(source.valueCoefficients))),
    "4bfe54fab9b9b78362287c035f06928f14a8561242bc23c2ee94e1ce754f9222");
  const values = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const policy = Buffer.alloc(input.length / 2);
  let maxError = 0;
  for (let i = 0; i < policy.length; i += 4) {
    const w = values.getFloat64(i * 2, true);
    policy.writeFloatLE(w, i);
    maxError = Math.max(maxError, Math.abs(policy.readFloatLE(i) - w));
  }
  assert(maxError < 1e-6);
  return { policy, original, maxError };
}

export function buildPolicy(dir: string) {
  const { policy, original, maxError } = exportPolicy();
  const wasm = readFileSync(join(dir, "policy.wasm"));
  const symbols = WebAssembly.Module.exports(new WebAssembly.Module(wasm));
  for (const name of ["__tvm_ffi_vm_load_executable", "starchess_policy_v1"])
    assert(symbols.some(x => x.name === name && x.kind === "function"), "Invalid StarChess library");
  const config = { model_type: "starchess", context_window_size: 5322, sliding_window_size: -1,
    tokenizer_files: ["tokenizer.json"], vocab_size: 1 };
  const tokenizer = { version: "1.0", added_tokens: [],
    model: { type: "WordLevel", vocab: { "[UNK]": 0 }, unk_token: "[UNK]" } };
  const tensor = { name: "policy", shape: [policy.length / 4], dtype: "float32",
    format: "raw", nbytes: policy.length, byteOffset: 0 };
  const cache = { metadata: { ParamSize: 1, ParamBytes: policy.length, BitsPerParam: 32 },
    records: [{ dataPath: "policy.bin", format: "raw-shard", nbytes: policy.length,
      md5sum: createHash("md5").update(policy).digest("hex"), records: [tensor] }] };
  const files = { "policy.bin": policy, "mlc-chat-config.json": Buffer.from(JSON.stringify(config)),
    "tokenizer.json": Buffer.from(JSON.stringify(tokenizer)), "tensor-cache.json": Buffer.from(JSON.stringify(cache)) };
  for (const [name, data] of Object.entries(files)) writeFileSync(join(dir, name), data);
  const manifest = { version: 1, model: FROZEN_MODEL_ID, policy: frozen.policyId, features: FEATURE_VERSION,
    shape: [FEATURES, STATE_FEATURES, HIDDEN], original, maxError,
    sha256: Object.fromEntries(Object.entries({ ...files, "policy.wasm": wasm }).map(([k, v]) => [k, hash(v)])) };
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  return manifest;
}
if (import.meta.main) console.log(buildPolicy(Bun.argv[2]!));
