// SPEC: _spec/runtime-protocol.puml
// Bounded regeneration: pin the CURRENT native sources into a fresh manifest
// so the native comment bridge binds the v2 feature/inference sources. The
// historical manifests stay untouched; the six SPEC-pointer delta files are
// hashed with their OLD first line restored so the delta mechanism survives
// verbatim. Run: bun artifacts/training-functional/native-source-v2-manifest.ts
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../../");
const OLD_MANIFEST = "_work/gpu-owner-recovery/runs/host-gpu-policy-record-correction-source-2/native-source-manifest.json";
const OUT_DIR = "_work/gpu-owner-recovery/runs/native-source-v2-features";
const DELTAS: Record<string, { old: string; current: string }> = {
  "Cargo.toml": { old: "# SPEC: _spec/architecture.puml", current: "# SPEC: _spec/ml-runtime-architecture.puml" },
  "crates/learning/Cargo.toml": { old: "# SPEC: _spec/architecture.puml", current: "# SPEC: _spec/ml-runtime-architecture.puml" },
  "crates/learning/src/batch.rs": { old: "// SPEC: _spec/architecture.puml", current: "// SPEC: _spec/ml-runtime-architecture.puml" },
  "crates/learning/src/lib.rs": { old: "// SPEC: _spec/architecture.puml, _spec/learning.puml", current: "// SPEC: _spec/ml-runtime-architecture.puml, _spec/learning.puml" },
  "crates/learning/src/model.rs": { old: "// SPEC: _spec/architecture.puml, _spec/learning.puml, _spec/representation.puml", current: "// SPEC: _spec/ml-runtime-architecture.puml, _spec/learning.puml, _spec/representation.puml" },
  "crates/learning/tests/model.rs": { old: "// SPEC: _spec/architecture.puml", current: "// SPEC: _spec/ml-runtime-architecture.puml" },
};

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const source = JSON.parse(readFileSync(resolve(ROOT, OLD_MANIFEST), "utf8")) as { path: string; sha256: string }[];
if (source.length !== 65) throw new Error("REGENERATION_MEMBERSHIP");

const rows = source.map((row) => {
  const bytes = readFileSync(resolve(ROOT, row.path));
  const delta = DELTAS[row.path];
  if (!delta) return { path: row.path, sha256: sha256(bytes) };
  const prefix = Buffer.from(delta.current + "\n");
  if (!bytes.subarray(0, prefix.length).equals(prefix)) throw new Error(`REGENERATION_FIRST_LINE:${row.path}`);
  const restored = Buffer.concat([Buffer.from(delta.old + "\n"), bytes.subarray(prefix.length)]);
  return { path: row.path, sha256: sha256(restored) };
});

mkdirSync(resolve(ROOT, OUT_DIR), { recursive: true });
const manifest = `${JSON.stringify(rows, null, 2)}\n`;
writeFileSync(resolve(ROOT, OUT_DIR, "native-source-manifest.json"), manifest);
writeFileSync(
  resolve(ROOT, OUT_DIR, "command.stdout"),
  `native-source-v2-features: regenerated at observation-v2 + inference-v2 sources\n` +
    `members=${rows.length} deltaMembers=${Object.keys(DELTAS).length}\n` +
    `manifestSha256=${sha256(Buffer.from(manifest))}\n` +
    `changedFromCorrectionRun2=${rows.filter((row, index) => row.sha256 !== source[index]!.sha256).map((row) => row.path).join(",")}\n`,
);
console.log(`manifest written: ${OUT_DIR}/native-source-manifest.json sha256=${sha256(Buffer.from(manifest))}`);
