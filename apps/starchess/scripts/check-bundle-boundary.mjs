// SPEC: _spec/ml-blind-trial.puml, _spec/ml-webgpu-policy.puml
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, "../dist/starchess");

const FORBIDDEN = [
  "apps/chess",
  "gameStore",
  "coachStore",
  "EnginePool",
  "stockfish",
  "web-llm",
  "@mlc-ai",
  "useChessBoard",
  "/chess/pieces/",
  "__trial",
  "__direct/checkpoint.json",
  "starchess.direct-policy.v1",
  "starchess_ml_trial",
  "CPU trial results",
  "WebLLM trial results",
  "Invalid WebLLM trial URL",
  "starchess_policy_v1",
  "Trial opponent ·",
];

if (!fs.existsSync(distDir)) {
  console.error(
    `Missing build output at ${distDir}. Run \`pnpm --filter @chess-coach/starchess build\` first.`,
  );
  process.exit(1);
}

/** @param {string} dir */
function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walk(full);
    } else if (entry.isFile()) {
      yield full;
    } else throw new Error("Unexpected non-regular bundle entry: " + full);
  }
}

const hits = [];
const hash = data => createHash("sha256").update(data).digest("hex");
const pins = JSON.parse(fs.readFileSync(path.join(__dirname, "web-policy.json"), "utf8"));
const policy = new Map();
let version;

for (const file of walk(distDir)) {
  const relative = path.relative(distDir, file).split(path.sep).join("/");
  if (relative.startsWith("ml-policy/")) {
    policy.set(relative, file);
    continue;
  }
  if (/\.(wasm|bin)$/.test(file)) hits.push({ file: path.relative(distDir, file), needle: "unexpected model asset" });
  // Skip binary assets; scan text-ish build outputs.
  if (!/\.(js|mjs|cjs|css|html|map|json|txt|svg)$/i.test(file)) continue;
  const content = fs.readFileSync(file, "utf8");
  if (/^assets\/opponent\.worker-[\w-]+\.js$/.test(relative)) {
    version = content.match(/\/starchess\/ml-policy\/([a-f0-9]{64})\//)?.[1];
  } else if (content.includes("ml-policy/") || content.includes("resolve/main/policy.wasm"))
    hits.push({ file: relative, needle: "policy outside opponent worker" });
  for (const needle of FORBIDDEN) {
    if (content.includes(needle)) {
      hits.push({ file: path.relative(distDir, file), needle });
    }
  }
}

if (version) {
  const digests = [];
  if (process.env.STARC_WASM_SHA256) pins.sha256["policy.wasm"] = process.env.STARC_WASM_SHA256;
  for (const name of Object.keys(pins.sha256)) {
    const relative = "ml-policy/" + version + "/" + (name === "engine.js" ? "" : "resolve/main/") + name;
    if (!policy.has(relative)) throw new Error("Missing policy asset: " + relative);
    const data = fs.readFileSync(policy.get(relative));
    const digest = hash(data);
    if (name === "policy.wasm") {
      const symbols = WebAssembly.Module.exports(new WebAssembly.Module(data));
      for (const symbol of ["__tvm_ffi_vm_load_executable", "starchess_policy_v1"])
        if (!symbols.some(item => item.name === symbol && item.kind === "function"))
          throw new Error("Invalid policy ABI: " + symbol);
    }
    if (digest !== pins.sha256[name]) throw new Error("Invalid policy asset: " + name);
    digests.push(digest);
    policy.delete(relative);
  }
  if (hash(digests.sort().join("")) !== version) throw new Error("Mismatched policy version");
}
for (const file of policy.keys()) hits.push({ file, needle: "unexpected policy asset" });

if (hits.length > 0) {
  console.error("Bundle boundary violations found in dist/starchess:");
  for (const { file, needle } of hits) {
    console.error(`  ${file}: forbidden substring "${needle}"`);
  }
  process.exit(1);
}

console.log("Bundle boundary check passed.");
