// SPEC: _spec/learning-runtime.puml, _spec/policy-runtime.puml
import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { encodeFeatures, enumerateCandidates } from "@chess-coach/policy";
import { encodeScoreRequestChecked } from "@chess-coach/contracts";
import { canonicalInitialObservation } from "../../contracts/src/initialization";
import { CheckpointScorer } from "../src/ladder/checkpoint-port";
import { BC_INJECTED_SCRIPT_ID, BC_SCRIPT_ID, bcCampaign } from "../src/ladder/bc-campaign";
import type { BcCampaignConfig } from "../src/ladder/bc-campaign";
import { decodeLadderGame } from "../src/ladder/record";
import { ladderCli } from "../src/ladder/cli";
import { matchHistoryFixture } from "./ladder-fixture";
import { repositoryScratch } from "./repository-scratch";

const base = fileURLToPath(new URL("../../../target/debug/", import.meta.url));
const sha256 = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");

const initialRecord = (): { bytes: Uint8Array; modelId: string } => {
  const spawned = Bun.spawnSync([`${base}examples/initial-record`], { env: { RAYON_NUM_THREADS: "2" }, stdout: "pipe", stderr: "pipe", timeout: 10_000 });
  if (spawned.exitCode !== 0) throw new Error(new TextDecoder().decode(spawned.stderr));
  const bytes = Uint8Array.from(spawned.stdout);
  return { bytes, modelId: sha256(bytes) };
};

const microConfig = (out: string): BcCampaignConfig => ({
  trainSeeds: [100],
  units: 1,
  maxWindows: 2,
  windowsPerEpisode: 4,
  episodes: 2,
  heldOutSeeds: [0],
  bins: { channel: `${base}policy-channel`, score: `${base}policy-score`, initialize: `${base}examples/initial-record` },
  bars: {
    agreementThreshold: 0,
    strengthMarginElo: 10_000,
    minFinishedUnits: 1,
    minWindows: 1,
    bootstrap: 20,
    level: 0.95,
    maxCandidateAbortRate: 1,
  },
  budgetMs: 30_000,
  skipInjectedDiagnostic: true,
  out,
});

test("CheckpointScorer scores a frozen checkpoint one-shot and rejects identity mismatches", async () => {
  const directory = repositoryScratch("bc-scorer-");
  const { bytes, modelId } = initialRecord();
  writeFileSync(`${directory}/model.bpk`, bytes, { mode: 0o600 });
  const config = { version: "chess-coach.model-config.v1", architecture: "mlp-relu-32", featureVersion: "chess-coach.features.v2",
    inputFeatures: 2660, hiddenUnits: 32, recordSha256: modelId };
  writeFileSync(`${directory}/config.json`, JSON.stringify(config));
  const observation = structuredClone(canonicalInitialObservation("w"));
  Reflect.set(observation.own, "minerals", 0);
  Reflect.set(observation.own, "gas", 0);
  const observationJson = JSON.stringify(observation);
  const candidates = enumerateCandidates(observationJson).candidates.slice(0, 2);
  const features = encodeFeatures(observationJson, candidates.map((candidate) => JSON.stringify(candidate)));
  const request = { version: "chess-coach.inference.v2" as const, featureVersion: features.featureVersion,
    requestId: "bc-scorer-test", modelId, rows: features.rows, values: Array.from(features.values) };
  const scorer = new CheckpointScorer({ executable: `${base}policy-score`, configPath: `${directory}/config.json`,
    recordPath: `${directory}/model.bpk`, modelId, clockNs: process.hrtime.bigint, workDeadlineNs: process.hrtime.bigint() + 30_000_000_000n });
  const raw = await scorer.score(encodeScoreRequestChecked(request).json);
  const response = JSON.parse(raw.json) as { logits: number[] };
  expect(response.logits).toHaveLength(features.rows);
  expect(response.logits.every((value) => Number.isFinite(value))).toBe(true);
  await scorer.close();
  // A request whose model identity does not match the checkpoint must fail
  // before any child is spawned.
  const wrongRequest = new CheckpointScorer({ executable: `${base}policy-score`, configPath: `${directory}/config.json`,
    recordPath: `${directory}/model.bpk`, modelId, clockNs: process.hrtime.bigint, workDeadlineNs: process.hrtime.bigint() + 30_000_000_000n });
  await expect(wrongRequest.score(encodeScoreRequestChecked({ ...request, modelId: "b".repeat(64) }).json)).rejects.toThrow("MODEL");
}, 30_000);

const stripVolatile = (value: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === "wallMs" || key === "phaseMs") continue;
    out[key] = typeof entry === "object" && entry !== null && !Array.isArray(entry)
      ? stripVolatile(entry as Record<string, unknown>)
      : entry;
  }
  return out;
};

test("the micro BC campaign trains through the native channel and writes every receipt", async () => {
  const out = repositoryScratch("bc-e2e-");
  const rerun = repositoryScratch("bc-e2e-rerun-");
  const first = microConfig(out);
  const receipt = await bcCampaign(first);
  expect(existsSync(`${out}/predeclaration.json`)).toBe(true);
  expect(existsSync(`${out}/checkpoint/initial.bpk`)).toBe(true);
  expect(existsSync(`${out}/corpus.json`)).toBe(true);
  expect(existsSync(`${out}/summary.json`)).toBe(true);
  expect(existsSync(`${out}/match-history.json`)).toBe(false);
  const corpus = JSON.parse(readFileSync(`${out}/corpus.json`, "utf8"));
  expect(corpus.coveredWindows).toBeGreaterThan(0);
  expect(corpus.windows).toBe(corpus.coveredWindows + corpus.notCoveredWindows);
  expect(receipt.episodes).toBeGreaterThan(0);
  expect(receipt.checkpoint.recordSha256).toHaveLength(64);
  for (const episode of ["episode-0", "episode-1"]) {
    const path = `${out}/episodes/${episode}.json`;
    if (!existsSync(path)) continue;
    const record = JSON.parse(readFileSync(path, "utf8"));
    expect(record.sampledDecisions).toBeGreaterThan(0);
    expect(Number.isFinite(record.objective)).toBe(true);
    expect(record.nonzeroPolicyGradient).toBe(true);
  }
  // Enumerated-only strength records carry the honest action set.
  for (const line of readFileSync(`${out}/strength/records.jsonl`, "utf8").trim().split("\n")) {
    const record = decodeLadderGame(line);
    expect(record.provenance.scorerKind).toBe("native");
    if (record.a === BC_SCRIPT_ID || record.b === BC_SCRIPT_ID) {
      expect(record.provenance.actionSet).toBe("enumerated");
    }
  }
  // Agreement records run the injected configuration, disclosed as such.
  for (const line of readFileSync(`${out}/agreement/records.jsonl`, "utf8").trim().split("\n")) {
    const record = decodeLadderGame(line);
    if (record.a === BC_INJECTED_SCRIPT_ID || record.b === BC_INJECTED_SCRIPT_ID) {
      expect(record.provenance.actionSet).toBe("enumerated+injected");
      expect(record.decisions.length).toBeGreaterThan(0);
    }
  }
  // Rerun equality on the durable identity: Burn record bytes are not
  // spawn-deterministic (identical parameters serialize differently), so the
  // invariant is the parameter hash + training trajectory + corpus, not the
  // record sha — record identity pins within a run only.
  await bcCampaign(microConfig(rerun));
  expect(stripVolatile(JSON.parse(readFileSync(`${rerun}/corpus.json`, "utf8"))))
    .toEqual(stripVolatile(corpus));
  const firstSummary = JSON.parse(readFileSync(`${out}/summary.json`, "utf8"));
  const secondSummary = JSON.parse(readFileSync(`${rerun}/summary.json`, "utf8"));
  expect(secondSummary.episodes).toBe(firstSummary.episodes);
  expect(secondSummary.checkpoint.parameterSha256).toBe(firstSummary.checkpoint.parameterSha256);
  expect(secondSummary.corpus).toEqual(firstSummary.corpus);
  expect(secondSummary.p1).toEqual(firstSummary.p1);
  expect(secondSummary.p2).toEqual(firstSummary.p2);
  expect(secondSummary.p3).toEqual(firstSummary.p3);
  for (const episode of ["episode-0", "episode-1"]) {
    const firstPath = `${out}/episodes/${episode}.json`;
    const secondPath = `${rerun}/episodes/${episode}.json`;
    if (!existsSync(firstPath)) continue;
    const firstEpisode = stripVolatile(JSON.parse(readFileSync(firstPath, "utf8")));
    const secondEpisode = stripVolatile(JSON.parse(readFileSync(secondPath, "utf8")));
    expect(secondEpisode.objective).toBe(firstEpisode.objective);
    expect(secondEpisode.sampledDecisions).toBe(firstEpisode.sampledDecisions);
    expect(secondEpisode.parameterSha256).toBe(firstEpisode.parameterSha256);
    expect(secondEpisode.argmaxAgreement).toBe(firstEpisode.argmaxAgreement);
  }
}, 300_000);

test("the CLI bc campaign accepts two explicitly supplied history exports", async () => {
  const fixture = repositoryScratch("bc-history-");
  const win = `${fixture}/win.json`, loss = `${fixture}/loss.json`;
  writeFileSync(win, JSON.stringify({ games: [matchHistoryFixture()] }));
  writeFileSync(loss, JSON.stringify({ games: [matchHistoryFixture("loss")] }));
  const out = `${fixture}/run`;
  const code = await ladderCli([
    "bc",
    "--train-seeds", "1",
    "--units", "1",
    "--max-windows", "2",
    "--windows-per-episode", "4",
    "--episodes", "2",
    "--heldout-seeds", "1",
    "--min-units", "1",
    "--min-windows", "1",
    "--bootstrap", "20",
    "--budget", "30000",
    "--skip-diagnostic",
    "--match-history", win,
    "--match-history", loss,
    "--out", out,
  ]);
  expect([0, 1, 2]).toContain(code);
  expect(existsSync(`${out}/summary.json`)).toBe(true);
  expect(existsSync(`${out}/predeclaration.json`)).toBe(true);
  const files = JSON.parse(readFileSync(`${out}/match-history.json`, "utf8"));
  expect(files).toMatchObject([
    { path: win, windows: 2, report: { perGame: [{ winner: "w", truncatedAt: null }] } },
    { path: loss, windows: 2, report: { perGame: [{ winner: "b", truncatedAt: null }] } },
  ]);
}, 300_000);
