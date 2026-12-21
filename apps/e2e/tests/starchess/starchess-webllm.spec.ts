// SPEC: _spec/ml-blind-trial.puml
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

const webllm = resolve(__dirname, "../../../chess/node_modules/@mlc-ai/web-llm");
const wasm = process.env.STARCHESS_MLC_WASM ??
  resolve(__dirname, "../../../starchess/public/models/starchess-mlc.wasm");
const root = "http://localhost:5175/__starchess-webllm/";
const moduleUrl = root + "index.js";

test.use({ serviceWorkers: "block" });

test("probe WebLLM GPU and local StarChess model prerequisites", async ({ page }) => {
  await page.route("**/*", route => {
    const url = route.request().url();
    if (url === root) {
      return route.fulfill({ contentType: "text/html", body: "<!doctype html><title>WebLLM probe</title>" });
    }
    if (url === moduleUrl) {
      return route.fulfill({ contentType: "text/javascript", path: resolve(webllm, "lib/index.js") });
    }
    return route.abort("blockedbyclient");
  });
  await page.goto(root);
  expect(await page.evaluate(() => window.isSecureContext)).toBe(true);
  const gpu = await page.evaluate(async url => {
    const { MLCEngine } = await import(url);
    const engine = new MLCEngine();
    try {
      const vendor: string = await engine.getGPUVendor();
      return { vendor, error: null };
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      if (error.name !== "WebGPUNotAvailableError" && error.name !== "OperationError" &&
          !/^(Unable to find a compatible GPU|Cannot initialize runtime because of requested max)/.test(error.message)) {
        throw error;
      }
      return { vendor: null, error: `${error.name}: ${error.message}` };
    }
  }, moduleUrl);

  const version = JSON.parse(readFileSync(resolve(webllm, "package.json"), "utf8")).version;
  const modelLibrary = !existsSync(wasm) ? "absent" :
    WebAssembly.validate(readFileSync(wasm)) ? "valid-wasm" : "invalid-wasm";
  const blockers = [
    gpu.error,
    modelLibrary === "absent" && `Missing StarChess MLC model library at ${wasm}`,
  ].filter(Boolean);
  console.log(JSON.stringify({
    probe: "starchess-webllm", version, gpu, modelLibrary, blockers, parity: "not-run",
  }));
  expect(modelLibrary, `Invalid StarChess MLC WASM at ${wasm}`).not.toBe("invalid-wasm");
  test.skip(blockers.length > 0, blockers.join(" | "));
  expect(typeof gpu.vendor).toBe("string");
});
