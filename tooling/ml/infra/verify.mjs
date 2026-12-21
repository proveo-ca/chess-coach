// SPEC: _spec/ml-infrastructure.puml
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const workspace = "http://127.0.0.1:5173/starchess/";
const host = "http://localhost:15173/starchess/";
const timeout = 10_000;

export function modelEndpoint(value) {
  if (!URL.canParse(value)) throw new Error("Invalid STARCHESS_MLC URL");
  const url = new URL(value);
  if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
      url.username || url.password || url.search || url.hash || !url.pathname.endsWith(".wasm")) {
    throw new Error("STARCHESS_MLC must be a loopback HTTP URL ending in .wasm");
  }
  return url.href;
}

export function matchingServer(local, remote) {
  return Boolean(local && remote && local.html.includes("<title>StarChess</title>") &&
    local.html.includes("/starchess/@vite/client") && local.client.includes("createHotContext") &&
    local.html.equals(remote.html) && local.client.equals(remote.client));
}

async function site(read) {
  return { html: await read(""), client: await read("@vite/client") };
}

export async function readSite(url) {
  const response = await fetch(url, {
    cache: "no-store", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok || !response.body) throw new Error("Missing site response");
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 1024 * 1024) {
      await reader.cancel();
      throw new Error("Oversized site response");
    }
    chunks.push(value);
  }
  return new Blob(chunks).text();
}

async function isolatedPage(context, origin, allowed) {
  const page = await context.newPage();
  const probe = new URL("/__starchess_device_probe", origin).href;
  await page.route("**/*", route => {
    const url = route.request().url();
    if (url === probe) return route.fulfill({ contentType: "text/html", body: "<!doctype html>" });
    return allowed.includes(url) ? route.continue() : route.abort("blockedbyclient");
  });
  await page.goto(probe, { timeout });
  return page;
}

async function hostSite(browser) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  try {
    const page = await isolatedPage(context, host, [host, host + "@vite/client"]);
    return await site(async path => Buffer.from(await page.evaluate(readSite, host + path)));
  } finally {
    await context.close();
  }
}

async function compute() {
  if (!isSecureContext || !navigator.gpu) return { status: "webgpu-unavailable" };
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) return { status: "no-adapter" };
  const info = adapter.info;
  const software = /swiftshader|llvmpipe|software|lavapipe/i.test(
    [info?.vendor, info?.architecture, info?.description].join(" "),
  );
  const fallback = software || (info?.isFallbackAdapter ?? adapter.isFallbackAdapter ?? null);
  const device = await adapter.requestDevice();
  try {
    device.pushErrorScope("validation");
    const source = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const target = device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const module = device.createShaderModule({ code: `
      @group(0) @binding(0) var<storage, read_write> result: array<u32>;
      @compute @workgroup_size(4) fn main(@builtin(local_invocation_index) i: u32) {
        result[i] = i * 3u + 7u;
      }
    ` });
    const pipeline = await device.createComputePipelineAsync({ layout: "auto", compute: { module, entryPoint: "main" } });
    const command = device.createCommandEncoder();
    const pass = command.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: source } }],
    }));
    pass.dispatchWorkgroups(1);
    pass.end();
    command.copyBufferToBuffer(source, 0, target, 0, 16);
    device.queue.submit([command.finish()]);
    await target.mapAsync(GPUMapMode.READ);
    const result = [...new Uint32Array(target.getMappedRange())];
    target.unmap();
    if (await device.popErrorScope()) return { status: "validation-error" };
    return { status: "readback", fallback, vendor: info?.vendor ?? null, result };
  } finally {
    device.destroy();
  }
}

async function checkLibrary(url) {
  const response = await fetch(url, { cache: "no-store", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (!response.ok || !response.body) return "unavailable";
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 64 * 1024 * 1024) {
      await reader.cancel();
      return "oversize";
    }
    chunks.push(value);
  }
  return WebAssembly.validate(await new Blob(chunks).arrayBuffer()) ? "valid-wasm" : "invalid-wasm";
}

async function probeDevice(browser, endpoint, report) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  try {
    const page = await isolatedPage(context, endpoint ?? host, endpoint ? [endpoint] : []);
    let timer;
    try {
      report.gpu = await Promise.race([
        page.evaluate(compute),
        new Promise(resolve => { timer = setTimeout(() => resolve({ status: "timeout" }), timeout); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    if (endpoint) report.library = await page.evaluate(checkLibrary, endpoint).catch(() => "unavailable");
  } finally {
    await context.close();
  }
}

export function ready(report) {
  return report.cdp && report.workspaceAvailable && report.forwarding === "matched" && report.gpu.status === "readback" &&
    report.gpu.fallback === false && JSON.stringify(report.gpu.result) === "[7,10,13,16]" &&
    ["valid-wasm", "not-requested"].includes(report.library);
}

async function verify(endpoint) {
  const report = {
    workspace, host, cdp: false, forwarding: "not-checked", gpuContext: "isolated-loopback",
    gpu: { status: "not-checked" },
    library: endpoint ? "not-checked" : "not-requested", inference: "not-run",
  };
  const local = await site(async path => Buffer.from(await readSite(workspace + path))).catch(() => null);
  report.workspaceAvailable = matchingServer(local, local);
  const { chromium } = createRequire(new URL("../../../apps/e2e/package.json", import.meta.url))("@playwright/test");
  let browser;
  try {
    const cdp = process.env.PROVEO_HOST_CDP_PORT
      ? execFileSync("proveo-host-cdp", ["exec", "printenv", "AGENT_BROWSER_CDP"], { encoding: "utf8", timeout }).trim()
      : "http://127.0.0.1:9222";
    browser = await chromium.connectOverCDP(cdp, { timeout });
    report.cdp = true;
    const remote = await hostSite(browser).catch(() => null);
    report.forwarding = !remote ? "host-unreachable" : !local ? "workspace-unreachable" :
      matchingServer(local, remote) ? "matched" : "mismatch";
    await probeDevice(browser, endpoint, report);
  } catch {
    if (report.cdp) report.gpu = { status: "device-error" };
  } finally {
    await browser?.close();
  }
  console.log(JSON.stringify({ ...report, ready: ready(report) }, null, 2));
  if (!ready(report)) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await verify(process.env.STARCHESS_MLC ? modelEndpoint(process.env.STARCHESS_MLC) : null);
}
