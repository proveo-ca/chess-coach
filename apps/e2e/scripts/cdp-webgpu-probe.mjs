#!/usr/bin/env bun
/**
 * One-shot Chrome DevTools Protocol capability probe.
 *
 * Purpose: settle the Level 3 ML browser-transport question (is WebGPU usable
 * in the real host Chrome?) without loading the app or any model.
 *
 * Modes:
 *   - "ws"    direct WebSocket CDP. Use when running ON the machine where
 *             Chrome listens (endpoint http://127.0.0.1:9222).
 *   - "http"  page self-report over plain HTTP. Used automatically for
 *             http://host.docker.internal:9222 from the coding VM, whose
 *             host-gateway bridge forwards CDP's HTTP endpoints but refuses
 *             WebSocket upgrades (502). The probe serves one ephemeral page
 *             on this VM; host Chrome opens it as its OWN new tab, evaluates
 *             WebGPU/WebGL locally, and POSTs the result back. The server
 *             stops immediately after the single report (or a 20s timeout).
 *
 * Scope / safety (both modes):
 *   - connects to an ALREADY RUNNING Chrome remote-debugging endpoint;
 *   - opens its OWN tab, then closes exactly that tab;
 *   - never inspects other tabs, cookies, history, or browsing data;
 *   - bounded; zero dependencies (global fetch + WebSocket + Bun.serve),
 *     runs under Bun >= 1.4 (Node can use the "ws" mode).
 *
 * Usage:
 *   bun apps/e2e/scripts/cdp-webgpu-probe.mjs [endpoint]
 *
 *   From the coding VM (auto-selects "http"):
 *     bun apps/e2e/scripts/cdp-webgpu-probe.mjs
 *   On the host itself (auto-selects "ws"):
 *     bun apps/e2e/scripts/cdp-webgpu-probe.mjs http://127.0.0.1:9222
 */
import { networkInterfaces } from "node:os";

const DEFAULT_ENDPOINT = "http://host.docker.internal:9222";
const ENDPOINT = process.env.CDP_ENDPOINT ?? process.argv[2] ?? DEFAULT_ENDPOINT;
const endpointHost = (() => { try { return new URL(ENDPOINT).hostname; } catch { return ""; } })();
const MODE = process.env.CDP_MODE ?? (endpointHost === "host.docker.internal" ? "http" : "ws");
const TIMEOUT_MS = 20_000;
const ADAPTER_TIMEOUT_MS = 4_000;

const fail = (reason) => {
  console.log(JSON.stringify({
    status: "FAIL",
    mode: MODE,
    endpoint: ENDPOINT,
    reason,
  }, null, 2));
  process.exit(1);
};

const CAPABILITY_EXPRESSION = `(async () => {
  const out = {};
  const adapterTimeout = ${ADAPTER_TIMEOUT_MS};
  out.userAgent = navigator.userAgent;
  out.hardwareConcurrency = navigator.hardwareConcurrency;
  try { out.deviceMemoryGB = navigator.deviceMemory; } catch (e) { out.deviceMemoryGB = null; }
  out.webgpu = !!(navigator.gpu && typeof navigator.gpu.requestAdapter === "function");
  if (out.webgpu) {
    try {
      const adapter = await Promise.race([
        navigator.gpu.requestAdapter(),
        new Promise((resolve) => setTimeout(() => resolve("__timeout__"), adapterTimeout)),
      ]);
      if (adapter === "__timeout__") { out.gpuAdapter = "requestAdapter timeout"; }
      else if (!adapter) { out.gpuAdapter = null; }
      else {
        try { out.gpuAdapter = adapter.info ? JSON.parse(JSON.stringify(adapter.info)) : null; }
        catch (e) { out.gpuAdapter = { error: String(e) }; }
        try {
          const device = await Promise.race([
            adapter.requestDevice(),
            new Promise((resolve) => setTimeout(() => resolve("__timeout__"), adapterTimeout)),
          ]);
          out.requestDevice = device === "__timeout__" ? "timeout" : !!device;
          if (device && device !== "__timeout__" && typeof device.destroy === "function") {
            try { device.destroy(); } catch (e) {}
          }
        } catch (e) { out.requestDeviceError = String(e); }
      }
    } catch (e) { out.webgpuError = String(e); }
  }
  try {
    const canvas = document.createElement("canvas");
    const gl2 = canvas.getContext("webgl2");
    const gl = gl2 || canvas.getContext("webgl");
    out.webgl2 = !!gl2;
    if (gl) {
      const dbg = gl.getExtension("WEBGL_debug_renderer_info");
      out.gpuRenderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : null;
      out.gpuVendor = dbg ? String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL)) : null;
    } else { out.gpuRenderer = null; }
  } catch (e) { out.webglError = String(e); }
  return out;
})()`;

const PROBE_PAGE = `<!doctype html>
<html>
  <head><meta charset="utf-8"><title>CDP WebGPU probe</title></head>
  <body>
    <p>CDP capability probe — this tab closes itself when the report is delivered.</p>
    <script>
      (async () => {
        const report = async (payload) => {
          try {
            await fetch("/report", { method: "POST", body: JSON.stringify(payload) });
          } catch (error) {}
        };
        try {
          const value = await (${CAPABILITY_EXPRESSION});
          await report(value);
        } catch (error) {
          await report({ __error: String(error) });
        }
      })();
    </script>
  </body>
</html>`;

/** Chrome reports ws://localhost:9222 even when reached through a gateway alias. */
const rewriteWsHost = (url) => {
  try {
    const target = new URL(url);
    target.host = new URL(ENDPOINT).host;
    target.protocol = "ws:";
    return target.toString();
  } catch {
    return url;
  }
};

const openTab = async (url) => {
  let target;
  try {
    const res = await fetch(`${ENDPOINT}/json/new?${url}`, { method: "PUT" });
    if (!res.ok) fail(`/json/new HTTP ${res.status}: ${(await res.text()).slice(0, 500)}`);
    target = await res.json();
  } catch (error) {
    fail(`could not create the probe tab: ${error?.message ?? String(error)}`);
  }
  if (!target?.id || !target?.webSocketDebuggerUrl) {
    fail("probe tab response is missing id/webSocketDebuggerUrl");
  }
  return target;
};

const closeTab = async (id) => {
  try { await fetch(`${ENDPOINT}/json/close/${id}`); } catch {}
};

const probeViaWebSocket = async () => {
  const target = await openTab("about:blank");
  const reply = await new Promise((resolve) => {
    let done = false;
    let ws = null;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { ws?.close(); } catch {}
      resolve(value);
    };
    const timer = setTimeout(
      () => finish({ __error: `probe timeout after ${TIMEOUT_MS}ms` }),
      TIMEOUT_MS,
    );
    try {
      ws = new WebSocket(rewriteWsHost(target.webSocketDebuggerUrl));
    } catch (error) {
      finish({ __error: `websocket construct failed: ${error?.message ?? String(error)}` });
      return;
    }
    ws.onopen = () => {
      ws.send(JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: { expression: CAPABILITY_EXPRESSION, returnByValue: true, awaitPromise: true },
      }));
    };
    ws.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data);
        if (message.id !== 1) return;
        if (message.error) {
          finish({ __error: `Runtime.evaluate: ${message.error.message ?? JSON.stringify(message.error)}` });
        } else if (message.result?.exceptionDetails) {
          finish({ __error: `page exception: ${message.result.exceptionDetails.text ?? "unknown"}` });
        } else {
          finish({ __value: message.result?.result?.value ?? null });
        }
      } catch (error) {
        finish({ __error: `bad CDP message: ${error?.message ?? String(error)}` });
      }
    };
    ws.onerror = () => finish({
      __error: "websocket error — the tab may have closed, or the endpoint requires direct loopback access",
    });
    ws.onclose = () => finish({ __error: "websocket closed before the probe reply arrived" });
  });
  await closeTab(target.id);
  if (reply.__error) fail(reply.__error);
  return reply.__value ?? null;
};

const probeViaHttpCallback = async () => {
  const interfaces = Object.values(networkInterfaces()).flat();
  const ipv4 = interfaces.filter((entry) =>
    entry && (entry.family === "IPv4" || entry.family === 4) && !entry.internal);
  const localIp = (ipv4.find((entry) => entry.address.startsWith("172.")) ?? ipv4[0])?.address;
  if (!localIp) fail("no non-internal IPv4 address is available to serve the callback page");

  let reportResolve;
  const reportPromise = new Promise((resolve) => { reportResolve = resolve; });
  let server;
  try {
    server = Bun.serve({
      port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        if (request.method === "GET" && url.pathname === "/probe") {
          return new Response(PROBE_PAGE, { headers: { "content-type": "text/html; charset=utf-8" } });
        }
        if (request.method === "POST" && url.pathname === "/report") {
          const body = await request.text();
          try { reportResolve(JSON.parse(body)); }
          catch (error) { reportResolve({ __error: `bad report JSON: ${error?.message ?? String(error)}` }); }
          return new Response(null, { status: 204 });
        }
        return new Response("not found", { status: 404 });
      },
    });
  } catch (error) {
    fail(`could not start the callback server: ${error?.message ?? String(error)}`);
  }
  if (!server.port) fail("callback server did not report a bound port");

  const target = await openTab(`http://${localIp}:${server.port}/probe`);
  const timer = setTimeout(
    () => reportResolve({
      __error: `page callback timeout after ${TIMEOUT_MS}ms — host Chrome may not reach this VM at ${localIp}`,
    }),
    TIMEOUT_MS,
  );
  const value = await reportPromise;
  clearTimeout(timer);
  await closeTab(target.id);
  server.stop(true);
  if (value?.__error) fail(value.__error);
  return value ?? null;
};

let version;
try {
  const res = await fetch(`${ENDPOINT}/json/version`);
  if (!res.ok) fail(`/json/version HTTP ${res.status}`);
  version = await res.json();
} catch (error) {
  fail(`endpoint unreachable: ${error?.message ?? String(error)}`);
}
if (!version?.Browser) fail("/json/version has no Browser field");

const value = MODE === "http" ? await probeViaHttpCallback() : await probeViaWebSocket();
console.log(JSON.stringify({
  status: "PASS",
  mode: MODE,
  endpoint: ENDPOINT,
  browser: version.Browser,
  ...value,
}, null, 2));
process.exit(0);
