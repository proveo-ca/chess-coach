// SPEC: _spec/ml-direct-policy.puml
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const hex = /^[a-f0-9]{64}$/;
const tokens = 2048, width = 12, stride = 32;

export function directTensor(checkpoint: string, expected: string) {
  assert(hex.test(expected) && checkpoint.length <= 1024 * 1024, "Invalid direct checkpoint");
  const { version, source, params, id } = JSON.parse(checkpoint);
  assert(version === "starchess.direct-policy.v1" && typeof source === "string" && hex.test(source));
  assert(Array.isArray(params) && params.length === (tokens + 1) * width && params.every(Number.isFinite));
  const payload = JSON.stringify({ version, source, params });
  assert(id === expected && createHash("sha256").update(payload).digest("hex") === id, "Direct checkpoint mismatch");
  assert(JSON.stringify({ version, source, params, id }) === checkpoint, "Unexpected direct checkpoint encoding");
  const policy = Buffer.alloc(2662 * stride * 4);
  for (let h = 0; h < width; ++h) {
    const output = params[tokens * width + h];
    policy.writeFloatLE(Math.abs(output), (2661 * stride + h) * 4);
    for (let f = 0; f < tokens; ++f) {
      policy.writeFloatLE(Math.sign(output) * params[f * width + h], (f * stride + h) * 4);
    }
  }
  assert(params.every(value => Number.isFinite(Math.fround(value))), "Non-finite WebLLM weight");
  return policy;
}

export function loadDirect(root: string, id: string) {
  assert(hex.test(id), "Expected STARC_DIRECT_ID");
  const dir = join(root, "direct-" + id);
  const file = join(dir, "checkpoint.json");
  for (const path of [dir, file]) {
    const info = lstatSync(path);
    assert(info.uid === process.getuid?.() && (info.mode & 0o077) === 0 &&
      (path === dir ? info.isDirectory() : info.isFile() && info.size <= 1024 * 1024), "Invalid direct checkpoint path");
  }
  const checkpoint = readFileSync(file, "utf8");
  return { id, checkpoint, policy: directTensor(checkpoint, id) };
}

export function stageDirect(root: string, checkpoint: string, id: string) {
  directTensor(checkpoint, id);
  const dir = join(root, "direct-" + id);
  if (mkdirSync(dir, { recursive: true, mode: 0o700 })) {
    writeFileSync(join(dir, "checkpoint.json"), checkpoint, { flag: "wx", mode: 0o600 });
  }
  assert.equal(loadDirect(root, id).checkpoint, checkpoint);
}
