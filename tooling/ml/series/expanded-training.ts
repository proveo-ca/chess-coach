// SPEC: _spec/ml-expanded-learning.puml
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, renameSync, writeFileSync } from "node:fs";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { EXPANDED_PROPOSAL_COUNT } from "../../../packages/starchess-ml/src/proposals";
import { readSplit } from "./train-sequence";
import { historyExamples, WINDOWS_PER_GAME, type Example } from "./expanded-examples";
import { curriculum } from "./expanded-curriculum";
import { fitVariants } from "./expanded-fit";

type Entries = Parameters<typeof historyExamples>[0];
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export const samples = (examples: Example[]) => examples.flatMap(({ input, targets }) => targets.length ? [{ input, targets }] : []);

function extract(entries: Entries) {
  const { counts, human, teacher } = historyExamples(entries);
  return { counts, human: samples(human), teacher: samples(teacher) };
}

function trainShard(entries: Entries) {
  return new Promise<ReturnType<typeof extract>>((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: entries });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", code => reject(new Error(`Training worker exited before reporting (${code})`)));
  });
}

export async function trainExpanded(path: string) {
  assert(path, "Expected a Review export path");
  mkdirSync(".cache/ml", { recursive: true });
  const dir = mkdtempSync(".cache/ml/expanded-");
  console.log(dir);
  const publish = (stage: string, payload: object) => {
    const content = JSON.stringify({ stage, ...payload }, null, 2) + "\n";
    writeFileSync(dir + "/health.partial", content, { mode: 0o600 });
    renameSync(dir + "/health.partial", dir + "/health.json");
    console.log(stage);
    return content;
  };
  publish("replay", {});
  const { training, validation, repeated, replay, source } = await readSplit(path);
  const windows = [...training, ...validation].reduce((n, row) => n + row.decisions.length, 0);
  assert(training.length && validation.length && windows * EXPANDED_PROPOSAL_COUNT <= 850_000,
    "Expanded training requires nonempty splits within the total row budget");
  const base = { source, replay, repeated: repeated.length, projectionWindowsPerGame: WINDOWS_PER_GAME };
  publish("extract", base);
  const width = Math.ceil(training.length / 6);
  const workers = [];
  for (let start = 0; start < training.length; start += width) {
    workers.push(trainShard(training.slice(start, start + width)));
  }
  const held = historyExamples(validation);
  const shards = await Promise.all(workers);
  const counts = shards[0]!.counts;
  for (const shard of shards.slice(1)) {
    for (const k of Object.keys(counts) as (keyof typeof counts)[]) counts[k] += shard.counts[k];
  }
  const human = shards.flatMap(shard => shard.human);
  const teacher = shards.flatMap(shard => shard.teacher);
  const data = {
    ...base, training: { ...counts, human: human.length, teacher: teacher.length },
    validation: { ...held.counts, human: samples(held.human).length, teacher: held.teacher.length },
  };
  publish("curriculum", data);
  const tactics = curriculum();
  assert(Object.values(tactics.counts).every(n => n > 0), "Missing curriculum target");
  const sha256: Record<string, string> = {};
  const { retention, ...results } = fitVariants({ human, teacher, curriculum: samples(tactics.examples) }, held,
    (name, bytes) => {
      writeFileSync(dir + "/" + name + ".bin", bytes, { mode: 0o600 });
      sha256[name] = digest(bytes);
    },
    (stage, metrics) => publish(stage, { ...data, sha256, metrics }));
  writeFileSync(dir + "/retention.json", JSON.stringify({ source, sha256, retention }, null, 2) + "\n", { mode: 0o600 });
  const report = publish("complete", { ...data, sha256, curriculum: tactics.counts, ...results });
  writeFileSync(dir + "/summary.json", report, { mode: 0o600 });
  return dir;
}

if (!isMainThread) parentPort!.postMessage(extract(workerData));
else if (import.meta.main) await trainExpanded(Bun.argv[2]!);
