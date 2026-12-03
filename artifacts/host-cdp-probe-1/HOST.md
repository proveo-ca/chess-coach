# One-shot host Chrome CDP capability probe

[Script](../../apps/e2e/scripts/cdp-webgpu-probe.mjs) · Purpose: measure WebGPU/WebGL availability in the real host Chrome to inform the Level 3 ML browser-transport decision. No app load, no model, no other tabs, no cookies/history access.

## Why it runs on the host

The coding VM reaches `http://host.docker.internal:9222` over plain HTTP only; its bridge refuses the CDP WebSocket upgrade (502), and the host Chrome cannot reach the VM's bridge IP back. Both failed attempts are retained:
`attempt-1-websocket-refused.stdout`, `attempt-2-http-callback-timeout.stdout`.

## Steps (on the host, with Chrome already running with `--remote-debugging-port=9222`)

1. Copy the script from the coding sandbox with your `sbx cp` flow and verify:

   ```sh
   sha256sum cdp-webgpu-probe.mjs
   # expected: d4050a77afdfd00d6c80c3ad8aeae560fa188dbbd5c8a78e56f70f1812dd66e5
   ```

2. Run once with the retained Bun (or Node ≥ 22):

   ```sh
   bun cdp-webgpu-probe.mjs http://127.0.0.1:9222
   ```

3. Return the full JSON output. A `PASS` reports browser version, `navigator.gpu`
   adapter info, `requestDevice` result, WebGL renderer/vendor, and CPU/memory hints.

## Scope

The script opens its own tab, evaluates one capability expression, and closes exactly that
tab. It performs no browsing, reads no other targets, changes no Chrome settings, and never
touches the training volume. After the probe, close the dedicated-profile Chrome window that
has remote debugging enabled to retire the debug port.
