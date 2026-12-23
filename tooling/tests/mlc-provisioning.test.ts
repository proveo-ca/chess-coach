// SPEC: _spec/ml-mlc-provisioning.puml
import { test, expect, beforeEach, afterEach } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const tools = resolve(import.meta.dir, "../ml/mlc");
const cache = resolve(import.meta.dir, "../../.cache/ml");
const cli = join(tools, "mlc.sh");
let fixture: string;
let root: string;

function command(name: string, body: string) {
  writeFileSync(join(fixture, name), "#!/bin/bash\n" + body + "\n", { mode: 0o700 });
}

beforeEach(() => {
  mkdirSync(cache, { recursive: true });
  fixture = mkdtempSync(join(cache, "mlc-test-"));
  root = join(fixture, "workspace");
  command("df", "echo volume 20000000 10 19000000 1% $2");
  command("findmnt", "echo rw");
  command("getconf", "echo glibc 2.39");
  command("uname", "echo Linux x86_64");
  command("curl", 'touch "$MLC_ROOT/fetch"; exit 1');
});
afterEach(() => rmSync(fixture, { recursive: true, force: true }));

function invoke(...args: string[]) {
  const result = Bun.spawnSync(["bash", cli, ...args], {
    env: {
      ...process.env, MLC_ROOT: root, MLC_JOBS: "2", PATH: fixture + ":" + process.env.PATH,
      PIP_TARGET: "/outside", PIP_PREFIX: "/outside", PIP_ROOT: "/outside", EM_CACHE: "/outside",
    },
  });
  return { code: result.exitCode, text: result.stdout.toString() + result.stderr.toString() };
}

test("cold preflight checks the selected volume without installing anything", () => {
  const check = invoke("check");
  expect(check.code).toBe(0);
  expect(check.text).toContain("16 GiB");
  expect(check.text).toContain(fixture);
  expect(invoke("check", "--ready").code).not.toBe(0);
  expect(invoke("run").text).toContain("run download first");
  expect(existsSync(root)).toBe(false);
});

test("download stops before network or writes on a constrained host", () => {
  command("df", "echo volume 20000000 10 100 1% $2");
  expect(invoke("download").text).toContain("insufficient disk space");
  command("df", 'if [[ $1 == -Pi ]]; then echo volume 100000 100000 0; else echo volume 20000000 0 20000000; fi');
  expect(invoke("download").text).toContain("insufficient inodes");
  command("findmnt", "echo rw,noexec");
  expect(invoke("download").text).toContain("executable volume");
  expect(existsSync(root)).toBe(false);
});

test("an unmanaged, shared or redirected cache cannot execute host tools", () => {
  mkdirSync(root, { mode: 0o700 });
  const file = join(root, "keep");
  writeFileSync(file, "original");
  expect(invoke("download").text).toContain("unmanaged");
  chmodSync(root, 0o777);
  expect(invoke("download").text).toContain("privately owned");
  chmodSync(root, 0o700);
  symlinkSync(fixture, join(root, "env"));
  expect(invoke("download").text).toContain("symlink");
  expect(readFileSync(file, "utf8")).toBe("original");
});

test("bad bootstrap bytes and stale locks fail closed", () => {
  command("curl", 'printf broken > "${!#}"');
  expect(invoke("download").code).not.toBe(0);
  expect(existsSync(join(root, "bin/micromamba"))).toBe(false);
  expect(existsSync(join(root, ".downloaded"))).toBe(false);
  writeFileSync(join(root, ".mlc-workspace"), "changed");
  expect(invoke("download").text).toContain("pins changed");
});

test("partial installs count cached space and isolate pip and Emscripten settings", () => {
  command("curl", 'env > "$MLC_ROOT/fetch"; exit 1');
  expect(invoke("download").code).not.toBe(0);
  const env = readFileSync(join(root, "fetch"), "utf8");
  expect(env).not.toMatch(/^(PIP_TARGET|PIP_PREFIX|PIP_ROOT|EM_CACHE)=/m);
  expect(env).toContain("TMPDIR=" + root + "/tmp");
  command("du", 'if [[ $1 == --inodes ]]; then echo 123787; else echo 8426124; fi');
  command("df", 'if [[ $1 == -Pi ]]; then echo volume 160000 123787 36213; else echo volume 16777216 8426124 8351092; fi');
  expect(invoke("check").code).toBe(0);
});

test("the reference compiler rejects a StarChess policy, invalid WASM and corrupt weights", () => {
  const path = join(fixture, "mlc-chat-config.json");
  const verify = () => Bun.spawnSync(["node", join(tools, "verify.mjs"), fixture]).stderr.toString();
  copyFileSync(resolve(import.meta.dir, "../../packages/starchess-ml/src/frozen-model.json"), path);
  expect(verify()).toContain("expected the Gemma 3");
  writeFileSync(path, JSON.stringify({
    model_type: "gemma3_text", quantization: "q0f32", context_window_size: 2048,
    prefill_chunk_size: 2048, model_config: { max_batch_size: 1 }, tokenizer_files: ["tokenizer.json"],
  }));
  writeFileSync(join(fixture, "tokenizer.json"), "{}");
  const wasm = "gemma-3-270m-q0f32-webgpu.wasm";
  writeFileSync(join(fixture, wasm), "invalid");
  expect(verify()).toContain("CompileError");
  copyFileSync(resolve(import.meta.dir, "../../apps/chess/public/models/chess-gemma-commentary-q0f32-MLC", wasm), join(fixture, wasm));
  writeFileSync(join(fixture, "tensor-cache.json"), JSON.stringify({
    records: Array(7).fill({ dataPath: "params_shard_0.bin", nbytes: 4, md5sum: "wrong" }),
  }));
  writeFileSync(join(fixture, "params_shard_0.bin"), "bad");
  expect(verify()).toContain("truncated weight shard");
  writeFileSync(join(fixture, "params_shard_0.bin"), "bad!");
  expect(verify()).toContain("weight checksum mismatch");
});

if (process.env.MLC_E2E_ROOT) {
  test("a mismatched source checkout stops before building", () => {
    root = process.env.MLC_E2E_ROOT!;
    command("git", "echo wrong-revision");
    expect(invoke("run").text).toContain("wrong source revision");
  }, 30000);

  test("the real host revalidates the cached reference without rebuilding", () => {
    root = process.env.MLC_E2E_ROOT!;
    command("df", "echo volume 20000000 19999000 1000 99% $2");
    const result = invoke("run");
    expect(result.code, result.text).toBe(0);
    expect(result.text).toContain("Verified 218 tensors, 7 shards");
    expect(result.text).toContain("Reusing ");
  }, 60000);
}
