// SPEC: _spec/apps/starchess/deployment.puml, _spec/apps/starchess/architecture/ml-adjutant.puml, _spec/ml-blind-trial.puml, _spec/ml-webgpu-policy.puml
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { URL, fileURLToPath } from "node:url";

import { defineConfig, mergeConfig, type UserConfig } from "vite";
import oxlintPlugin from "vite-plugin-oxlint";
import { VitePWA } from "vite-plugin-pwa";
import solid from "vite-plugin-solid";

function policyAssets() {
  const root = resolve(fileURLToPath(new URL("../../", import.meta.url)), process.env.MLC_ROOT || ".cache/ml/mlc");
  const folder = join(root, "starchess");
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
  if (version !== 1 || model !== "dec3187087734463557ebec0d274a7295d0c5d67e597f8aed2edb0affa64fe13" ||
    sha256?.["policy.bin"] !== "e94fa48eb7781d4b90740117e92e2f86e4f56c481ef94e9bd706fa889a21e2b6")
    throw new Error("Wrong WebLLM policy. Rebuild the frozen model library.");
  const prefix = "/starchess/__trial/" + hash(manifest) + "/";
  const assets = new Map<string, Buffer>();
  for (const file of ["policy.wasm", "policy.bin", "mlc-chat-config.json", "tokenizer.json", "tensor-cache.json"]) {
    const data = read(file);
    if (hash(data) !== sha256[file]) throw new Error("Invalid WebLLM artifact " + file);
    if (file === "policy.wasm" && !data.includes("starchess_policy_v1"))
      throw new Error("Unexpected StarChess policy ABI");
    assets.set(prefix + "resolve/main/" + file, data);
  }
  assets.set(prefix + "engine.js", readFileSync(new URL("../chess/node_modules/@mlc-ai/web-llm/lib/index.js", import.meta.url)));
  return { prefix, assets };
}

function localTrial(mode: string, command: string): UserConfig {
  if (!["trial", "trial-qa"].includes(mode)) return {};
  const id = process.env.STARC_TRIAL_ID;
  if (command !== "serve" || !id || !/^[a-f0-9]{64}$/.test(id)) throw new Error("Expected a local trial server and STARC_TRIAL_ID");
  const file = fileURLToPath(new URL("../../.cache/ml/browser-" + id + "/checkpoint.json", import.meta.url));
  const checkpoint = readFileSync(file, "utf8");
  if (checkpoint.length > 1024 * 1024) throw new Error("Trial payload exceeds 1 MiB");
  const gpu = mode === "trial-qa" && process.env.STARC_WEBGPU === "1" ? policyAssets() : undefined;
  return {
    cacheDir: gpu ? "node_modules/.vite-webgpu" : "node_modules/.vite-trial",
    server: { port: 5174 },
    define: {
      "import.meta.env.VITE_STARC_TRIAL_ID": JSON.stringify(id),
      "import.meta.env.VITE_STARC_WEBGPU": JSON.stringify(gpu ? "1" : "0"),
      "import.meta.env.VITE_STARC_POLICY_URL": JSON.stringify(gpu?.prefix ?? ""),
    },
    plugins: [{
      name: "starchess-local-trial",
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const asset = gpu?.assets.get(req.url ?? "");
          if (!asset && req.url !== "/starchess/__trial/checkpoint.json") return next();
          if (req.method !== "GET" || !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(req.headers.host ?? "") ||
              (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin")) {
            res.statusCode = 403;
            return res.end();
          }
          const suffix = req.url?.split(".").at(-1);
          res.setHeader("Content-Type", suffix === "js" ? "text/javascript" : suffix === "wasm" ?
            "application/wasm" : suffix === "bin" ? "application/octet-stream" : "application/json");
          res.setHeader("Cache-Control", "no-store");
          res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
          res.end(asset ?? checkpoint);
        });
      },
    }],
  };
}

const base: UserConfig = {
  base: "/starchess/",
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

export default defineConfig(({ mode, command }) => mergeConfig(base, localTrial(mode, command)));
