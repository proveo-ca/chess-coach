// SPEC: _spec/ml-webgpu-policy.puml
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

export function convertPolicy(input: Uint8Array) {
  assert.equal(input.byteLength, 85184 * 8);
  const values = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const policy = Buffer.alloc(input.length / 2);
  let maxError = 0;
  for (let i = 0; i < policy.length; i += 4) {
    const w = values.getFloat64(i * 2, true);
    policy.writeFloatLE(w, i);
    maxError = Math.max(maxError, Math.abs(policy.readFloatLE(i) - w));
  }
  assert(maxError < 1e-6, "Unrepresentable WebLLM weights");
  return { policy, maxError };
}

export function tensorCache(policy: Buffer) {
  const tensor = { name: "policy", shape: [policy.length / 4], dtype: "float32",
    format: "raw", nbytes: policy.length, byteOffset: 0 };
  const cache = { metadata: { ParamSize: 1, ParamBytes: policy.length, BitsPerParam: 32 },
    records: [{ dataPath: "policy.bin", format: "raw-shard", nbytes: policy.length,
      md5sum: createHash("md5").update(policy).digest("hex"), records: [tensor] }] };
  return Buffer.from(JSON.stringify(cache));
}
