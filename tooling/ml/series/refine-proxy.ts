// SPEC: _spec/ml-challenger.puml
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { decodeObservation } from "../../../packages/contracts/src";
import { planKey } from "../../../packages/contracts/src/plan";
import type { LadderSideDriver } from "../../../packages/runtime/src/ladder/drivers";
import { predictedPlans, safeProxyPlan } from "../../../packages/starchess-ml/src/opponent";
import { proxyPool } from "./human-proxy";
import { proxyOpenings, runProxyArena } from "./proxy-arena";
import { loadTrainingCandidate } from "./train-history";
import { boundedEncoder, fitSequence, loadSequence, measureSequences, readSplit, saveSequence } from "./train-sequence";

export const proxyIdentity = (id: string) => createHash("sha256").update("starchess.proxy.v3:12:48:256:" + id).digest("hex");


export function proxyChoices(observation: string, weights: Float64Array, complete = false) {
  const plans = predictedPlans(observation, weights, 12);
  if (!complete) return plans;
  const seen = new Set(plans.map(planKey));
  return [...plans, ...proxyPool(observation).filter(p => !seen.has(p.key) && safeProxyPlan(p.plan)).map(p => p.plan)].slice(0, 256);
}

export function sequenceDriver(weights: Float64Array, scriptId = "human-proxy"): LadderSideDriver {
  return { scriptId, kind: "recipient", plan({ observationJson, side }) {
    assert.equal(decodeObservation(observationJson).side, side);
    return { actions: proxyChoices(observationJson, weights)[0]! };
  } };
}

if (import.meta.main) {
  const [history, path, candidatePath] = Bun.argv.slice(2);
  assert(history && path && candidatePath, "Expected history, sequence trial and contender");
  const dir = mkdtempSync(".cache/ml/refined-");
  console.log(dir);
  const { training, validation, repeated, source } = await readSplit(history);
  const trial = await loadSequence(path);
  assert(trial.split === "train" && trial.source === source);
  const held = validation.flatMap(g => g.decisions);
  const imitation = measureSequences(held, obs => proxyChoices(obs, trial.weights, true));
  console.log(JSON.stringify(imitation));
  const all = [...training, ...repeated, ...validation].flatMap(g => g.decisions);
  const encoded = all.map(boundedEncoder());
  const { weights, curve } = fitSequence(encoded.flat(), []);
  const checkpoint = saveSequence(dir + "/proxy.json", weights, source, "full");
  const model = await loadSequence(dir + "/proxy.json");
  assert.equal(checkpoint, model.id);
  const modelId = proxyIdentity(checkpoint);
  const health = { modelId, checkpoint, source, trial: trial.id, imitation, curve, decisions: all.length,
    excluded: encoded.filter(r => !r.length).length, width: 12, limit: 256 };
  writeFileSync(dir + "/health.json", JSON.stringify(health, null, 2), { mode: 0o600 });
  const panel = await proxyOpenings(history, source, 10);
  const summary = await runProxyArena({ modelId, sourceSha256: source, driver: sequenceDriver(model.weights) },
    await loadTrainingCandidate(candidatePath), panel, dir);
  console.log(JSON.stringify(summary));
  assert(summary.valid);
}
