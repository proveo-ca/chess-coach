// SPEC: _spec/apps/starchess/deployment.puml, _spec/apps/starchess/architecture/ml-adjutant.puml, _spec/ml-blind-trial.puml, _spec/ml-webgpu-policy.puml, _spec/ml-direct-policy.puml
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { URL, fileURLToPath } from "node:url";

import { defineConfig, mergeConfig, type UserConfig } from "vite";
import oxlintPlugin from "vite-plugin-oxlint";
import { VitePWA } from "vite-plugin-pwa";
import solid from "vite-plugin-solid";
import { loadDirect } from "../../tooling/ml/webgpu/direct";
import { convertPolicy, tensorCache } from "../../tooling/ml/webgpu/tensor";

function policyAssets(trial?: { id: string; checkpoint: string }, direct?: ReturnType<typeof loadDirect>) {
  const root = resolve(fileURLToPath(new URL("../../", import.meta.url)), process.env.MLC_ROOT || ".cache/ml/mlc");
  const folder = join(root, "starchess");
  if (process.env.STARC_WEBGPU !== "1" && !existsSync(join(folder, "manifest.json"))) return;
  function check(path: string, directory: boolean) {
    const stat = lstatSync(path);
    if (stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0 ||
        !(directory ? stat.isDirectory() : stat.isFile() && stat.size <= 16 * 1024 * 1024))
      throw new Error("Expected a private MLC workspace and regular policy files");
  }
  for (const dir of [root, folder]) check(dir, true);
  const read = (name: string) => {
    const path = join(folder, name);
    check(path, false);
    return readFileSync(path);
  };
  const manifest = read("manifest.json").toString("utf8");
  const { version, model, sha256 } = JSON.parse(manifest);
  const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
  const pins = JSON.parse(readFileSync(new URL("./scripts/web-policy.json", import.meta.url), "utf8"));
  if (version !== 1 || model !== pins.model || !sha256)
    throw new Error("Wrong WebLLM policy. Rebuild the frozen model library.");
  const digests: Record<string, string> = { ...pins.sha256 };
  if (process.env.STARC_WASM_SHA256) digests["policy.wasm"] = process.env.STARC_WASM_SHA256;
  const versionHash = hash(Object.values(digests).sort().join("") + (direct ? direct.id + hash(direct.policy) : ""));
  const prefix = "/starchess/" + (trial ? "__trial/" : "ml-policy/") + versionHash + "/";
  const assets = new Map<string, Buffer>();
  for (const [file, expected] of Object.entries(digests)) {
    const engine = file === "engine.js";
    const data = engine ? readFileSync(new URL("../chess/node_modules/@mlc-ai/web-llm/lib/index.js", import.meta.url)) : read(file);
    if (hash(data) !== expected || (!engine && sha256[file] !== expected)) throw new Error("Invalid WebLLM artifact " + file);
    if (file === "policy.wasm" && !data.includes("starchess_policy_v1"))
      throw new Error("Unexpected StarChess policy ABI");
    const bytes = direct && file === "policy.bin" ? direct.policy :
      direct && file === "tensor-cache.json" ? tensorCache(direct.policy) : data;
    assets.set(prefix + (engine ? "" : "resolve/main/") + file, bytes);
  }
  const sri = (file: string) => "sha256-" + Buffer.from(digests[file], "hex").toString("base64");
  let challenger = prefix;
  if (trial) {
    const data = JSON.parse(trial.checkpoint);
    if (data.variant === "expanded-v2" && data.arm !== "adaptive") {
      if (typeof data.weights !== "string" || data.weights.length !== 908632) throw new Error("Invalid training weights");
      const { policy } = convertPolicy(Buffer.from(data.weights, "base64"));
      const cache = tensorCache(policy);
      challenger = "/starchess/__trial/" + hash([versionHash, trial.id, hash(policy), hash(cache)].join("")) + "/";
      for (const [path, bytes] of new Map(assets)) {
        const tensor = path.endsWith("/policy.bin") ? policy : path.endsWith("/tensor-cache.json") ? cache : bytes;
        assets.set(challenger + path.slice(prefix.length), tensor);
      }
    }
  }
  return { prefix, challenger, assets, integrity: {
    model_lib: sri("policy.wasm"), config: sri("mlc-chat-config.json"), tokenizer: { "tokenizer.json": sri("tokenizer.json") },
  } };
}

function localTrial(command: string) {
  const id = process.env.STARC_TRIAL_ID;
  if (command !== "serve" || !id || !/^[a-f0-9]{64}$/.test(id)) throw new Error("Expected a local trial server and STARC_TRIAL_ID");
  const file = fileURLToPath(new URL("../../.cache/ml/browser-" + id + "/checkpoint.json", import.meta.url));
  const info = lstatSync(file);
  if (!info.isFile() || info.size > 1024 * 1024) throw new Error("Invalid trial payload");
  const checkpoint = readFileSync(file, "utf8");
  if (checkpoint.length > 1024 * 1024) throw new Error("Trial payload exceeds 1 MiB");
  return { id, checkpoint };
}

export function dependencyCache(cacheDir: string): UserConfig {
  return {
    cacheDir,
    optimizeDeps: { esbuildOptions: { define: { __STARCHESS_VITE_CACHE__: JSON.stringify(cacheDir) } } },
  };
}

function policyConfig(mode: string, command: string): UserConfig {
  if (mode === "direct" && (command !== "serve" || process.env.STARC_TRIAL_ID))
    throw new Error("The direct policy requires a separate local server without a trial");
  const direct = mode === "direct" ? loadDirect(fileURLToPath(new URL("../../.cache/ml/", import.meta.url)),
    process.env.STARC_DIRECT_ID ?? "") : undefined;
  const trial = ["trial", "trial-qa"].includes(mode) ? localTrial(command) : undefined;
  const enabled = trial ? process.env.STARC_WEBGPU === "1" : process.env.STARC_WEBGPU !== "0";
  const gpu = enabled ? policyAssets(trial, direct) : undefined;
  if (trial && mode === "trial" && (gpu || JSON.parse(trial.checkpoint).variant === "expanded-v2")) {
    if (!gpu || !process.env.STARC_QUALIFICATION) throw new Error("Requires WebLLM and STARC_QUALIFICATION");
    execFileSync("bun", ["--no-env-file", "--no-install", "tooling/ml/series/admit-trial.ts",
      resolve(process.env.STARC_QUALIFICATION), trial.id, createHash("sha256").update(trial.checkpoint).digest("hex"),
      gpu.prefix, gpu.challenger], { cwd: fileURLToPath(new URL("../../", import.meta.url)), timeout: 120000 });
  }
  const cacheDir = direct ? "node_modules/.vite-direct" :
    trial ? (gpu ? "node_modules/.vite-webgpu" : "node_modules/.vite-trial") : "node_modules/.vite";
  const local = direct ?? trial;
  const checkpointPath = direct ? "/starchess/__direct/checkpoint.json" : "/starchess/__trial/checkpoint.json";
  return {
    ...(command === "serve" && dependencyCache(cacheDir)),
    ...(trial && {
      server: { port: 5174, warmup: { clientFiles: ["./src/ml/opponent.worker.ts"] } },
    }),
    define: {
      "import.meta.env.VITE_STARC_DIRECT_ID": JSON.stringify(direct?.id ?? ""),
      "import.meta.env.VITE_STARC_TRIAL_ID": JSON.stringify(trial?.id ?? ""),
      "import.meta.env.VITE_STARC_WEBGPU": JSON.stringify(gpu ? "1" : "0"),
      "import.meta.env.VITE_STARC_POLICY_URL": JSON.stringify(gpu?.prefix ?? ""),
      "import.meta.env.VITE_STARC_CHALLENGER_URL": JSON.stringify(trial && gpu ? gpu.challenger : ""),
      "import.meta.env.VITE_STARC_POLICY_INTEGRITY": JSON.stringify(gpu?.integrity ?? null),
    },
    plugins: [{
      name: "starchess-policy",
      generateBundle() {
        if (!gpu || trial) return;
        for (const [url, source] of gpu.assets)
          this.emitFile({ type: "asset", fileName: url.slice("/starchess/".length), source });
      },
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const asset = gpu?.assets.get(req.url ?? "");
          if (!asset && (!local || req.url !== checkpointPath)) return next();
          if (req.method !== "GET" || (local && !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(req.headers.host ?? "")) ||
              (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin")) {
            res.statusCode = 403;
            return res.end();
          }
          const suffix = req.url?.split(".").at(-1);
          res.setHeader("Content-Type", suffix === "js" ? "text/javascript" : suffix === "wasm" ?
            "application/wasm" : suffix === "bin" ? "application/octet-stream" : "application/json");
          res.setHeader("Cache-Control", "no-store");
          res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
          res.end(asset ?? local?.checkpoint);
        });
      },
    }],
  };
}

const base: UserConfig = {
  base: "/starchess/",
  worker: { format: "es" },
  build: {
    outDir: "dist/starchess",
  },
  plugins: [
    solid(),
    oxlintPlugin(),
    VitePWA({
      registerType: "autoUpdate",
      filename: "sw.js",
      // Keep SW registration under /starchess/ (Vite base).
      scope: "/starchess/",
      workbox: {
        cacheId: "starchess-shell",
        skipWaiting: true,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        globIgnores: ["ml-policy/**"],
        globPatterns: [
          "**/*.{js,css,html,ico,svg,png,webp,woff,woff2,webmanifest}",
        ],
        // Small shell only — no engine / WebLLM / Stockfish exception.
        maximumFileSizeToCacheInBytes: 2 * 1024 * 1024,
        navigateFallback: "/starchess/index.html",
        navigateFallbackDenylist: [/^\/chess/, /^\/$/],
      },
      manifest: {
        name: "StarChess",
        short_name: "StarChess",
        description: "Fog-of-war chess with StarCraft specials",
        start_url: "/starchess/",
        scope: "/starchess/",
        display: "standalone",
        background_color: "#000000",
        theme_color: "#005F7F",
        // The Blue BattleShip (public/icon*.svg); PNGs from scripts/build-icons.sh.
        icons: [
          { src: "/starchess/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
          { src: "/starchess/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "/starchess/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
          {
            src: "/starchess/icon-maskable.svg",
            sizes: "any",
            type: "image/svg+xml",
            purpose: "maskable",
          },
          {
            src: "/starchess/icon-maskable-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
    }),
  ],
  resolve: {
    dedupe: ["solid-js", "chess.js"],
    alias: [
      { find: "~", replacement: fileURLToPath(new URL("./src", import.meta.url)) },
      {
        find: /^@chess-coach\/starchess-core$/,
        replacement: fileURLToPath(new URL("../../packages/starchess-core/src/index.ts", import.meta.url)),
      },
      {
        find: "@chess-coach/client-platform",
        replacement: fileURLToPath(new URL("../../packages/client-platform/src/index.ts", import.meta.url)),
      },
    ],
  },
  server: {
    port: 5175,
    strictPort: true,
    host: "127.0.0.1",
  },
};

export default defineConfig(({ mode, command }) => mergeConfig(base, policyConfig(mode, command)));
