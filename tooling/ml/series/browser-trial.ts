// SPEC: _spec/ml-blind-trial.puml, _spec/ml-webgpu-policy.puml, _spec/ml-expanded-learning.puml
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { initializeGame, openGame, settleGame } from "../../../packages/contracts/src/game-session";
import { planKey } from "../../../packages/contracts/src/plan";
import { mulberry32 } from "../../../packages/starchess-core/src";
import { planMl, loadFrozenModel, TUTORIAL_PLANNING_PROFILE } from "../../../packages/starchess-ml/src";
import { loadChallenger } from "../../../packages/starchess-ml/src/challenger";
import { ablationModels, expandedModel, variants } from "./ablation";
import { expandedCheckpoints, loadExpandedModels } from "./expanded-model";
import { loadValue } from "./fit-value";
import { snapshotContext } from "./panel";
import { read, write } from "./population";
import { loadSequence } from "./train-sequence";

export async function prepareTrial(sequenceFile: string, valueFile: string, manifest: string) {
  const sequence = await loadSequence(sequenceFile);
  const value = await loadValue(valueFile);
  const frozen = loadFrozenModel();
  const { ids, selection } = JSON.parse(await read(manifest));
  const variant: typeof variants[number] = selection === undefined ? "combined" : selection;
  assert(variants.includes(variant), "Expected a qualification manifest");
  const reference = ablationModels(sequence, value, value)[variant];
  const id = reference.modelId;
  assert.deepEqual([id, frozen.modelId, sequence.id, value.id], [ids.challenger, ids.frozen, ids.trial, ids.value]);
  const checkpoint = variant === "expanded" ? { variant } : { sequence: JSON.parse(await read(sequenceFile, 1024 * 1024)), value: value.weights,
    ...(variant === "combined" ? {} : { variant }) };
  return prepareFixtures(reference, checkpoint);
}

export async function prepareFixtures(reference: ReturnType<typeof loadFrozenModel>, checkpoint: object) {
  const frozen = loadFrozenModel();
  const id = reference.modelId;
  const candidate = await loadChallenger(JSON.stringify(checkpoint), id);
  const fixtures: object[] = [];
  let session = initializeGame();
  for (let i = 0; i < 4; i++) {
    session = openGame(session).session;
    const snapshot = session.snapshot;
    const seed = 1966 ^ snapshot.turn;
    const plans = (["w", "b"] as const).map(side => {
      const ctx = () => snapshotContext(session, side, mulberry32(seed));
      const run = (model: typeof frozen) => planMl(snapshot, ctx(), model, TUTORIAL_PLANNING_PROFILE);
      const expected = run(reference);
      assert.equal(planKey(run(candidate)), planKey(expected));
      const { rng: _rng, ...context } = ctx();
      fixtures.push({ snapshot, seed, context, frozen: run(frozen), challenger: expected });
      return expected;
    });
    session = settleGame(session, { w: plans[0]!, b: plans[1]! }).session;
  }
  return { id, checkpoint, fixtures };
}

if (import.meta.main) {
  const [sequence, value, manifest] = Bun.argv.slice(2);
  const trained = sequence === "--trained-qa";
  const standalone = sequence === "--expanded-qa" && !value && !manifest;
  assert(standalone || (sequence && value && manifest), "Expected sequence trial, value weights and Arena manifest");
  async function trainedFixtures(dir: string, arm: string) {
    const checkpoints = await expandedCheckpoints(dir);
    assert(Object.hasOwn(checkpoints, arm), "Unknown training arm");
    const variant = arm as keyof typeof checkpoints;
    return prepareFixtures((await loadExpandedModels(dir))[variant], checkpoints[variant]);
  }
  const data = trained ? await trainedFixtures(value!, manifest!) : standalone ? await prepareFixtures(expandedModel(), { variant: "expanded" }) :
    await prepareTrial(sequence!, value!, manifest!);
  const dir = ".cache/ml/browser-" + data.id;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const [name, content] of Object.entries({ checkpoint: data.checkpoint, fixtures: data.fixtures })) {
    const path = dir + "/" + name + ".json";
    if (await Bun.file(path).exists()) assert.deepEqual(JSON.parse(await read(path)), content);
    else write(path, content);
  }
  console.log(data.id);
}
