// SPEC: _spec/ml-blind-trial.puml, _spec/ml-webgpu-policy.puml
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { loadChallenger } from "../../../packages/starchess-ml/src/challenger";
import { FROZEN_MODEL_ID } from "../../../packages/starchess-ml/src/model";
import { prepareFixtures } from "./browser-trial";
import { verifyExpandedQualification } from "./expanded-arena";
import { digest } from "./fit-value";
import { read } from "./population";

type Measurement = {
  arm: string; backend: string; prefix: string; samples: number; scored: number; startup: number;
  p50: number; p95: number; max: number; maxError: number;
  adapters: { isFallbackAdapter: boolean; vendor: string; architecture: string; description: string }[];
};
type Hardware = { suite: string; id: string; checkpoint: string; fixtures: string; measurements: Measurement[] };
type Admission = { valid: boolean; strengthPass: boolean; ids: { frozen: string; challenger: string } };

export function admitTrial(result: Admission, report: Hardware, expected: Omit<Hardware, "measurements">, prefixes: string[]) {
  assert(result.valid && result.strengthPass, "Failed strength qualification");
  assert.equal(result.ids.frozen, FROZEN_MODEL_ID);
  assert.equal(result.ids.challenger, expected.id);
  const { measurements, ...identity } = report;
  assert.deepEqual(identity, expected);
  assert(Array.isArray(measurements) && measurements.length === 2);
  for (const [index, row] of measurements.entries()) {
    assert.equal(row.arm, index ? "challenger" : "frozen");
    assert.equal(row.prefix, prefixes[index]);
    assert.equal(row.backend, "webllm");
    assert.equal(row.samples, 24);
    assert.equal(row.scored, 8 * (index ? 256 : 12));
    assert([row.startup, row.p50, row.p95, row.max, row.maxError].every(n => Number.isFinite(n) && n >= 0));
    assert(row.startup < 4000 && row.p50 <= row.p95 && row.p95 <= row.max && row.max < 500 && row.maxError < 1e-4);
    assert(Array.isArray(row.adapters) && row.adapters.length > 0);
    for (const gpu of row.adapters) {
      assert.equal(gpu.isFallbackAdapter, false);
      assert(!/swiftshader|llvmpipe|software|lavapipe/i.test([gpu.vendor, gpu.architecture, gpu.description].join(" ")));
    }
  }
}

if (import.meta.main) {
  const [directory, id, checkpoint, frozenURL, challengerURL] = Bun.argv.slice(2);
  assert(directory && id && checkpoint && frozenURL && challengerURL && /^[a-f0-9]{64}$/.test(id));
  const { summary, manifest } = await verifyExpandedQualification(directory);
  assert(summary.strengthPass, "Failed strength qualification");
  const base = ".cache/ml/browser-" + id;
  const raw = await read(base + "/checkpoint.json", 1024 * 1024);
  assert.equal(createHash("sha256").update(raw).digest("hex"), checkpoint);
  const data = JSON.parse(raw);
  assert.equal(data.training, manifest.training);
  assert.equal(data.arm, manifest.selection);
  const model = await loadChallenger(raw, id);
  const { fixtures } = await prepareFixtures(model, data);
  const hardware: Hardware = JSON.parse(await read(base + "/hardware.json", 65536));
  admitTrial(summary, hardware, { suite: "starchess.hardware.v1", id, checkpoint, fixtures: digest(fixtures) },
    [frozenURL, challengerURL]);
  console.log("WebLLM human trial admitted", id);
}
