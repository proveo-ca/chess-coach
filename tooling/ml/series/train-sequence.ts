// SPEC: _spec/ml-challenger.puml, _spec/ml-direct-policy.puml
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { actionKey, planKey } from "../../../packages/contracts/src/plan";
import { readBoundedCorpusFile } from "../../../packages/runtime/src/corpus";
import { MAX_CORPUS_FILE_BYTES } from "../../../packages/runtime/src/ladder/match-history";
import { mulberry32 } from "../../../packages/starchess-core/src";
import type { Plan } from "../../../packages/starchess-ml/src/search";
import {
  HIDDEN, PARAMS, SEQUENCE_VERSION, TOKENS, sequenceContext, sequenceForward, sequencePlans, type SequenceRow,
} from "../../../packages/starchess-ml/src/sequence";
import { proxyPool } from "./human-proxy";
import { splitHumanGames } from "./train-human-proxy";

type Decision = { observation: string; target: Plan };
type Sample = { rows: SequenceRow[]; label: number };
const sha = (x: string | Uint8Array) => createHash("sha256").update(x).digest("hex");
export function encodeDecision({ observation, target }: Decision): Sample[] {
  return encodeSteps(sequenceContext(observation), target);
}

export function encodeSteps(next: ReturnType<typeof sequenceContext>, target: Plan): Sample[] {
  const prefix = [];
  const samples: Sample[] = [];
  for (let i = 0; i <= target.length; i++) {
    const rows = next(prefix);
    const label = i === target.length ? 0 : rows.findIndex(r => r.action && actionKey(r.action) === actionKey(target[i]!));
    if (label < 0) return [];
    samples.push({ rows, label });
    if (label) prefix.push(rows[label]!.action!);
  }
  return samples;
}

export function boundedEncoder(remaining = 850_000) {
  return (decision: Decision) => {
    const samples = encodeDecision(decision);
    for (const sample of samples) remaining -= sample.rows.length;
    assert(remaining >= 0, "Sequence training row budget exceeded");
    return samples;
  };
}

export function fitSequence(train: Sample[], validation: Sample[], epochs = 9,
  publish: (entry: { epoch: number; train: number; validation: number | null }, params: Float64Array) => void = () => {}) {
  assert(train.length && train.length < 100000);
  const rng = mulberry32(20261220);
  const weights = Float64Array.from({ length: PARAMS }, () => (rng() - 0.5) * 0.12);
  const accum = new Float64Array(PARAMS).fill(0.01);
  const grad = new Float64Array(PARAMS);
  const order = train.map((_, i) => i);
  const curve = [];
  const out = HIDDEN * TOKENS;
  for (let epoch = 1; epoch <= epochs; epoch++) {
    let loss = 0;
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [order[i], order[j]] = [order[j]!, order[i]!];
    }
    for (const index of order) {
      const { rows, label } = train[index]!;
      const { logp, hidden } = sequenceForward(weights, rows);
      loss -= logp[label]!;
      const touched = new Set([TOKENS]);
      rows.forEach(({ features }, i) => {
        const d = Math.exp(logp[i]!) - Number(i === label);
        for (const f of features) touched.add(f);
        for (let h = 0; h < HIDDEN; h++) {
          const activation = hidden[i * HIDDEN + h]!;
          grad[out + h] += d * activation;
          const residual = d * weights[out + h]! * (1 - activation * activation);
          for (const f of features) grad[f * HIDDEN + h] += residual;
        }
      });
      for (const f of touched) for (let h = 0; h < HIDDEN; h++) {
        const j = f * HIDDEN + h;
        accum[j] += grad[j]! ** 2;
        weights[j] -= 0.055 * grad[j]! / Math.sqrt(accum[j]!);
        grad[j] = 0;
      }
    }
    const nll = validation.reduce((sum, { rows, label }) => sum - sequenceForward(weights, rows).logp[label]!, 0);
    const entry = { epoch, train: loss / train.length, validation: validation.length ? nll / validation.length : null };
    curve.push(entry);
    publish(entry, weights);
  }
  return { weights, curve };
}

export function saveSequence(path: string, weights: Float64Array, source: string, split: "train" | "full") {
  assert(weights.length === PARAMS && weights.every(Number.isFinite));
  const payload = { version: SEQUENCE_VERSION, source, split, params: Array.from(weights) };
  const id = sha(JSON.stringify(payload));
  writeFileSync(path, JSON.stringify({ ...payload, id }), { mode: 0o600, flag: "wx" });
  return id;
}

export async function loadSequence(path: string) {
  const input = await readBoundedCorpusFile(path, 1024 * 1024);
  const { id, ...payload } = JSON.parse(new TextDecoder().decode(input));
  assert(payload.version === SEQUENCE_VERSION && ["train", "full"].includes(payload.split));
  assert(Array.isArray(payload.params) && payload.params.length === PARAMS && payload.params.every(Number.isFinite));
  assert(sha(JSON.stringify(payload)) === id, "Sequence checksum failed");
  return { id: String(id), split: String(payload.split), source: String(payload.source), weights: Float64Array.from(payload.params) };
}

export function measureSequences(decisions: Decision[], predict: (observation: string) => Plan[], baseline = false) {
  const counter = () => ({ actual: 0, covered: 0, first: 0, top5: 0 });
  const counts = { plans: counter(), gas: counter(), promotions: counter(), deploy: counter(), mines: counter() };
  const times = [];
  let pool = 0, prior = 0, slots = 0, predictedGas = 0, predictedPromotion = 0;
  for (const { observation, target } of decisions) {
    const start = performance.now();
    const plans = predict(observation);
    times.push(performance.now() - start);
    assert(plans.length);
    const key = planKey(target);
    const rank = plans.findIndex(p => planKey(p) === key);
    if (baseline) prior += Number(proxyPool(observation).some(p => p.key === key));
    slots += Number(rank >= 0 && rank < 4);
    pool += plans.length;
    const gas = (p: Plan) => p.some(a => a.kind === "stimStep");
    const promote = target.find(a => a.promotion);
    predictedGas += Number(gas(target) && gas(plans[0]!));
    predictedPromotion += Number(promote && plans[0]!.some(a => a.promotion && a.to === promote.to) || false);
    for (const c of [counts.plans, gas(target) && counts.gas, promote && counts.promotions,
      target.some(a => a.kind === "deploy") && counts.deploy, target.some(a => a.kind === "spiderMine") && counts.mines]) {
      if (!c) continue;
      c.actual++;
      c.covered += Number(rank >= 0);
      c.first += Number(rank === 0);
      c.top5 += Number(rank >= 0 && rank < 5);
    }
  }
  times.sort((a, b) => a - b);
  return { counts, predictedPromotion, predictedGas, prior: baseline ? prior : undefined, top4: slots, pool,
    latencyMs: { p50: times[Math.floor(times.length / 2)], p95: times[Math.floor(times.length * 0.95)], max: times.at(-1) } };
}

export async function readSplit(path: string) {
  const bytes = await readBoundedCorpusFile(path, MAX_CORPUS_FILE_BYTES);
  return { ...splitHumanGames(JSON.parse(new TextDecoder().decode(bytes)), true), source: sha(bytes) };
}

if (import.meta.main) {
  const dir = mkdtempSync(".cache/ml/sequence-");
  console.log(dir);
  const { training, validation, source, replay } = await readSplit(Bun.argv[2]!);
  const train = training.flatMap(g => g.decisions);
  const test = validation.flatMap(g => g.decisions);
  const encode = boundedEncoder();
  const rows = train.map(encode);
  const held = test.map(encode);
  const excluded = { train: rows.filter(r => !r.length).length, test: held.filter(r => !r.length).length };
  const { weights, curve } = fitSequence(rows.flat(), held.flat(), 9, entry => console.log(entry));
  const id = saveSequence(dir + "/trial.json", weights, source, "train");
  const report = measureSequences(test, obs => sequencePlans(obs, weights).map(x => x.plan), true);
  const health = { id, source, replay, decisions: train.length, excluded, curve, report };
  writeFileSync(dir + "/health.json", JSON.stringify(health, null, 2), { mode: 0o600 });
  console.log(JSON.stringify(health));
}
