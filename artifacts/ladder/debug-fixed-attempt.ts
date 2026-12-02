// SPEC: _spec/match-runtime.puml
// One-shot diagnostic for the fixed-attempt "late startup emission" failure:
// replays the exact test scenario and prints the thrown error chain plus the
// leftover factory-scratch contents. Read-only with respect to production
// state; all paths stay inside the repository scratch area.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { decodeGpuJobReply } from "../../packages/contracts/src/gpu-job";
import { runGpuJobLoop } from "../../packages/runtime/src/gpu-job";
import { syntheticCorpus } from "../../packages/runtime/tests/match-fixture";
import { registerGpuOwnerFixture } from "../../packages/runtime/tests/fixtures/gpu-owner/register";
import { gpuOwnerTestRoot, inputStream } from "../../packages/runtime/tests/fixtures/gpu-owner/support";

const fixture = registerGpuOwnerFixture(gpuOwnerTestRoot("gpu-late-debug"));
const writes: string[] = [];
let now = 0n;
const failure = await runGpuJobLoop({
  sessionId: fixture.sessionId,
  layout: fixture.layout,
  input: inputStream(fixture.startJson + "\n"),
  clockNs: () => now,
  loadCorpus: async () => syntheticCorpus(0),
  loadStrategic: async () => null,
  write: async (json) => {
    writes.push(json);
    if (decodeGpuJobReply(json).kind === "startup") now = 10_000_000_000n;
  },
}).then(
  () => null,
  (error) => error,
);

console.log("writes:", writes.map((json) => decodeGpuJobReply(json).kind));
console.log(
  "error:",
  failure === null ? "NONE" : failure instanceof Error ? `${failure.name}: ${failure.message}` : String(failure),
);
if (failure instanceof AggregateError) {
  console.log("aggregate errors:", failure.errors.map((error) => String(error)));
}
const scratchRoot = fixture.layout.factory.scratchRoot;
console.log("scratchRoot:", scratchRoot, readdirSync(scratchRoot));
for (const name of readdirSync(scratchRoot)) {
  const path = join(scratchRoot, name);
  try {
    console.log("  ", name, readdirSync(path));
  } catch (error) {
    console.log("  ", name, "(not readable)", String(error));
  }
}
