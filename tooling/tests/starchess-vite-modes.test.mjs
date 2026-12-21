// SPEC: _spec/ml-blind-trial.puml
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import appConfig, { dependencyCache } from "../../apps/starchess/vite.config.ts";

const root = resolve(import.meta.dirname, "../../apps/starchess");
const { createServer } = createRequire(join(root, "package.json"))("vite");

function developmentConfig() {
  const saved = process.env.STARC_WEBGPU;
  try {
    process.env.STARC_WEBGPU = "0";
    return appConfig({ command: "serve", mode: "development" });
  } finally {
    if (saved === undefined) delete process.env.STARC_WEBGPU;
    else process.env.STARC_WEBGPU = saved;
  }
}

async function browserVersion(scratch, directory) {
  const config = developmentConfig();
  expect(config.cacheDir).toBe("node_modules/.vite");
  const { cacheDir, optimizeDeps } = directory === config.cacheDir ? config : dependencyCache(directory);
  const server = await createServer({
    root,
    configFile: false,
    envFile: false,
    logLevel: "silent",
    plugins: config.plugins.filter(plugin => plugin.name === "solid"),
    resolve: config.resolve,
    cacheDir: join(scratch, cacheDir),
    server: { middlewareMode: true, watch: null, hmr: false },
    optimizeDeps: { ...optimizeDeps, noDiscovery: true, force: true },
  });
  try {
    const { pluginContainer } = server.environments.client;
    const router = await pluginContainer.resolveId("@solidjs/router");
    const entry = await server.transformRequest("/@fs" + router.id);
    const url = entry.code.match(/"([^"]*\/routing\.js\?v=[^"]+)"/)?.[1];
    expect(url).toBeTruthy();
    const version = new URL(url, "file:///").searchParams.get("v");
    expect(version).toBeTruthy();
    const routing = await server.transformRequest(url);
    for (const dep of ["solid-js", "solid-js/web"]) {
      const { id } = await pluginContainer.resolveId(dep);
      expect(id).toContain(`/${directory}/deps/`);
      expect(new URL(id, "file:///").searchParams.get("v")).toBe(version);
      expect(routing.code).toContain(id);
    }
    return version;
  } finally {
    await server.close();
  }
}

test("Solid and its router share a stable browser version unique to each StarChess Vite mode", async () => {
  const parent = resolve(root, "../../.cache/ml");
  mkdirSync(parent, { recursive: true });
  const scratch = mkdtempSync(join(parent, "vite-modes-"));
  try {
    const normal = await browserVersion(scratch, "node_modules/.vite");
    const cpu = await browserVersion(scratch, "node_modules/.vite-trial");
    const gpu = await browserVersion(scratch, "node_modules/.vite-webgpu");
    expect(new Set([normal, cpu, gpu]).size).toBe(3);
    expect(await browserVersion(scratch, "node_modules/.vite")).toBe(normal);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
