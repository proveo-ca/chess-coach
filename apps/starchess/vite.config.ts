// SPEC: _spec/apps/starchess/deployment.puml, _spec/apps/starchess/architecture/ml-adjutant.puml, _spec/ml-blind-trial.puml
import { readFileSync } from "node:fs";
import { URL, fileURLToPath } from "node:url";

import { defineConfig, mergeConfig, type UserConfig } from "vite";
import oxlintPlugin from "vite-plugin-oxlint";
import { VitePWA } from "vite-plugin-pwa";
import solid from "vite-plugin-solid";

function localTrial(mode: string, command: string): UserConfig {
  if (!["trial", "trial-qa"].includes(mode)) return {};
  const id = process.env.STARC_TRIAL_ID;
  if (command !== "serve" || !id || !/^[a-f0-9]{64}$/.test(id)) throw new Error("Expected a local trial server and STARC_TRIAL_ID");
  const file = fileURLToPath(new URL("../../.cache/ml/browser-" + id + "/checkpoint.json", import.meta.url));
  const checkpoint = readFileSync(file, "utf8");
  if (checkpoint.length > 1024 * 1024) throw new Error("Trial payload exceeds 1 MiB");
  return {
    cacheDir: "node_modules/.vite-trial",
    server: { port: 5174 },
    define: { "import.meta.env.VITE_STARC_TRIAL_ID": JSON.stringify(id) },
    plugins: [{
      name: "starchess-local-trial",
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.url !== "/starchess/__trial/checkpoint.json") return next();
          if (req.method !== "GET" || !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(req.headers.host ?? "") ||
              (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin")) {
            res.statusCode = 403;
            return res.end();
          }
          res.setHeader("Content-Type", "application/json");
          res.setHeader("Cache-Control", "no-store");
          res.end(checkpoint);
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
