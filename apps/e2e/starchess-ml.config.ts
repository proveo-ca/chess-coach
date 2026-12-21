// SPEC: _spec/ml-webgpu-policy.puml
import { defineConfig } from "@playwright/test";

const production = process.env.STARC_PRODUCTION_WEBGPU === "1";
if (!production && !/^[a-f0-9]{64}$/.test(process.env.STARC_TRIAL_ID ?? "")) throw Error("Set STARC_TRIAL_ID");
const gpu = process.env.STARC_WEBGPU === "1";
const software = gpu && process.env.STARC_SOFTWARE_GPU === "1";
const port = production ? 5183 : gpu ? 5177 : 5176;
const baseURL = `http://127.0.0.1:${port}/starchess/`;
export default defineConfig({
  testDir: "./tests/starchess",
  testMatch: production ? "starchess-production-ml.spec.ts" :
    gpu ? ["starchess-trial.spec.ts", "starchess-webllm.spec.ts"] : "starchess-trial.spec.ts",
  timeout: 120000,
  workers: 1,
  retries: 0,
  webServer: {
    command: `pnpm exec vite ${production ? "preview" : "--mode trial-qa"} --port ${port} --strictPort`,
    cwd: "../starchess",
    url: baseURL,
    reuseExistingServer: false,
  },
  use: {
    baseURL,
    serviceWorkers: "block",
    launchOptions: software ? { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--enable-unsafe-webgpu"] } : {},
  },
});
