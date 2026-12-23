// SPEC: _spec/ml-infrastructure.puml
import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { matchingServer, modelEndpoint, readSite, ready } from "../ml/infra/verify.mjs";

const root = resolve(import.meta.dirname, "../..");
const rust = resolve(root, "tooling/ml/infra/rust.sh");

test("CDP site reads stop before redirects and reject oversized pages", async () => {
  const requests = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
    const path = new URL(req.url).pathname;
    requests.push(path);
    if (path === "/") return Response.redirect(new URL("/unexpected", req.url).href);
    return new Response("x".repeat(1024 * 1024 + 1));
  } });
  try {
    await expect(readSite(server.url.href)).rejects.toThrow();
    await expect(readSite(server.url.href + "large")).rejects.toThrow("Oversized");
    expect(requests).toEqual(["/", "/large"]);
  } finally {
    server.stop(true);
  }
});

test("host forwarding requires the same StarChess HTML and live Vite client", () => {
  const html = Buffer.from("<title>StarChess</title><script src='/starchess/@vite/client'></script>");
  const client = Buffer.from("export function createHotContext() {}");
  const site = { html, client };
  expect(matchingServer(site, site)).toBe(true);
  expect(matchingServer(site, null)).toBe(false);
  expect(matchingServer(null, site)).toBe(false);
  expect(matchingServer(site, { html, client: Buffer.from("createHotContext()") })).toBe(false);
  const other = { html: Buffer.from("<title>Chess</title>"), client };
  expect(matchingServer(other, other)).toBe(false);
});

test("WebGPU readiness requires a hardware compute readback, a verified host path and valid requested library", () => {
  const gpu = { status: "readback", fallback: false, result: [7, 10, 13, 16] };
  const report = { cdp: true, workspaceAvailable: true, forwarding: "matched", gpu, library: "valid-wasm" };
  expect(ready(report)).toBe(true);
  expect(ready({ ...report, library: "not-requested" })).toBe(true);
  for (const change of [
    { cdp: false }, { workspaceAvailable: false }, { forwarding: "mismatch" }, { library: "invalid-wasm" },
    { gpu: { status: "no-adapter" } }, { gpu: { ...gpu, fallback: true } }, { gpu: { ...gpu, fallback: null } },
    { gpu: { ...gpu, result: [0, 0, 0, 0] } },
  ]) {
    expect(ready({ ...report, ...change })).toBe(false);
  }
});

test("the optional WASM prerequisite only accepts loopback URLs", () => {
  for (const origin of ["localhost", "127.0.0.1", "[::1]"]) {
    const url = "http://" + origin + ":5174/starchess/weights.wasm";
    expect(modelEndpoint(url)).toBe(url);
  }
  for (const url of [
    "file:///etc/passwd", "http://user@localhost/weights.wasm", "http://localhost.evil.test/weights.wasm",
    "https://example.org/weights.wasm", "http://localhost/?path=weights.wasm", "http://localhost/weights.json",
  ]) {
    expect(() => modelEndpoint(url)).toThrow();
  }
});

test("Rust verification uses the local lock and rejects unsupported actions", () => {
  const parent = resolve(root, ".cache/ml");
  mkdirSync(parent, { recursive: true });
  const fixture = mkdtempSync(resolve(parent, "rust-test-"));
  try {
    for (const executable of ["rustc", "cargo"]) {
      const path = resolve(fixture, executable);
      writeFileSync(path, '#!/bin/sh\nprintf "%s\\n" "$*"\n');
      chmodSync(path, 0o700);
    }
    const run = action => Bun.spawnSync(["bash", rust, action], {
      env: { ...process.env, PATH: fixture + ":" + process.env.PATH },
    });
    expect(run("build").stdout.toString()).toContain("build --locked -p chess-coach-policy-io --bins --example initial-record");
    expect(run("test").stdout.toString()).toContain("test --locked --workspace --all-targets");
    expect(run("publish").exitCode).toBe(2);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

if (process.env.STARCHESS_INFRA_E2E === "1") {
  test("live host CDP accurately reports forwarding and adapter availability", () => {
    const result = Bun.spawnSync(["node", resolve(root, "tooling/ml/infra/verify.mjs")]);
    const report = JSON.parse(result.stdout.toString());
    expect(report.workspace).toBe("http://127.0.0.1:5173/starchess/");
    expect(report.host).toBe("http://localhost:5174/starchess/");
    expect(report.cdp).toBe(true);
    expect(report.workspaceAvailable).toBe(true);
    expect(report.forwarding).not.toBe("not-checked");
    expect(report.gpu.status).not.toBe("not-checked");
    expect(result.exitCode).toBe(ready(report) ? 0 : 1);
    expect(report.inference).toBe("not-run");
  }, 60000);
}
