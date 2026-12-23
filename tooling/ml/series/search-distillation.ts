// SPEC: _spec/ml-architecture-series.puml
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { openGame, settleGame, type GamePlans } from "../../../packages/contracts/src/game-session";
import { FEATURE_VERSION } from "../../../packages/policy/src/index";
import { deriveLadderStream } from "../../../packages/runtime/src/ladder/rng";
import { drawStream } from "../../../packages/runtime/src/rng";
import { createPolicyProposer, encodePolicyPlans, PROPOSAL_COUNT, SEARCH_SLOTS } from "../../../packages/starchess-ml/src/policy";
import { encodeRankingInput } from "../../../packages/starchess-ml/src/ranker";
import {
  replyScenarios,
  scorePlan,
  select,
  strategicShortlist,
  type SearchProposer,
} from "../../../packages/starchess-ml/src/search";
import { epochOrders, Ranker, rankerTrainingSettings, verifyGradient } from "../ranker";
import { prepareLearnedValue } from "./learned-value";
import { snapshotContext, trainingOpenings } from "./panel";

export const QUALIFIED_MODEL = {
  modelId: "dec3187087734463557ebec0d274a7295d0c5d67e597f8aed2edb0affa64fe13",
  policyId: "4d6b6d1ed1058c83902ba981cc0539892e4545be0e82bd4ecfc41075fe948f90",
  valueId: "08c95d7ec9bf0b7f0fd6688360ec7d3d0355eff64d863342c1f9c1453deea1e6",
} as const;

const SIDES = ["w", "b"] as const;
const SETTINGS = {
  version: "starchess.search-distillation.v1",
  trainingCount: 18,
  windowsPerGame: 16,
  sampleEvery: 2,
  proposalCount: PROPOSAL_COUNT,
  searchSlots: SEARCH_SLOTS,
} as const;

type ModelInput = ReturnType<typeof encodeRankingInput>;
type Sample = ModelInput & { teacher: number };

function harvest() {
  const openings = trainingOpenings().slice(0, SETTINGS.trainingCount);
  assert.equal(new Set(openings.map(opening => opening.identity)).size, SETTINGS.trainingCount);
  const samples: Sample[] = [];
  const observations = new Set<string>();
  const digest = createHash("sha256");
  const counts = { considered: 0, duplicateObservation: 0, unsupported: 0, teacherBeyondIncumbent: 0, teacherBeatsStrategic: 0 };
  for (const { opening, seedIndex, identity } of openings) {
    let session = structuredClone(opening.session);
    const streams = {
      w: deriveLadderStream(`search-distillation:${seedIndex}`, "w", "strategic"),
      b: deriveLadderStream(`search-distillation:${seedIndex}`, "b", "strategic"),
    };
    for (let window = 0; window < SETTINGS.windowsPerGame && session.phase !== "terminal"; window++) {
      session = openGame(session).session;
      if (session.phase === "terminal") break;
      const plans: GamePlans = { w: [], b: [] };
      for (const side of SIDES) {
        const context = snapshotContext(session, side, () => {
          const draw = drawStream(streams[side]);
          streams[side] = draw.after;
          return draw.uniform;
        });
        plans[side] = select(session.snapshot, context).selected;
        if (window % SETTINGS.sampleEvery !== 0) continue;
        counts.considered++;
        const observation = context.observationJson;
        assert(observation);
        if (observations.has(observation)) {
          counts.duplicateObservation++;
          continue;
        }
        const pool = strategicShortlist(session.snapshot, context, SETTINGS.proposalCount);
        const scenarios = replyScenarios(session.snapshot, context);
        if (pool.length < 2 || scenarios.length === 0) {
          counts.unsupported++;
          continue;
        }
        const rows = encodePolicyPlans(pool, side).flatMap(row => {
          const score = scorePlan(row.plan, side, scenarios);
          return score === null ? [] : [{ ...row, score }];
        });
        if (rows.length < 2 || rows[0]!.index !== 0) {
          counts.unsupported++;
          continue;
        }
        let teacher = 0;
        for (let row = 1; row < rows.length; row++) {
          if (rows[row]!.score > rows[teacher]!.score + 1e-9) teacher = row;
        }
        const target = rows[teacher]!;
        counts.teacherBeyondIncumbent += Number(target.index >= SETTINGS.searchSlots);
        counts.teacherBeatsStrategic += Number(target.index > 0);
        observations.add(observation);
        samples.push({ ...encodeRankingInput(observation, rows.map(row => row.row)), teacher });
        digest.update(JSON.stringify([identity, side, window, observation, rows.map(({ key, score }) => [key, score]), teacher]) + "\n");
      }
      session = settleGame(session, plans).session;
    }
  }
  assert(samples.length >= 32, "Search distillation has too few supported training windows");
  return {
    samples,
    observations,
    counts,
    trainingOpenings: openings.map(({ seedIndex, identity }) => ({ seedIndex, identity })),
    trainingDataSha256: digest.digest("hex"),
  };
}

function agreement(model: Ranker, samples: readonly Sample[]): number {
  let matches = 0;
  for (const sample of samples) {
    const { logits } = model.forward(sample);
    let best = 0;
    for (let index = 1; index < logits.length; index++) {
      if (logits[index]! > logits[best]!) best = index;
    }
    if (best === sample.teacher) matches++;
  }
  return matches / samples.length;
}

function prepareDistilledPolicy() {
  const data = harvest();
  const model = new Ranker();
  const gradientMaxAbsoluteError = verifyGradient(data.samples[0]!);
  const agreementBefore = agreement(model, data.samples);
  const epochCrossEntropy = epochOrders(data.samples.length).map(order =>
    order.reduce((sum, index) => sum + model.train(data.samples[index]!), 0) / order.length);
  assert(epochCrossEntropy.every(Number.isFinite));
  const agreementAfter = agreement(model, data.samples);
  const digest = createHash("sha256").update(JSON.stringify([SETTINGS, FEATURE_VERSION]));
  for (const parameter of [model.stateWeights, model.actionWeights, model.output, model.bias]) {
    digest.update(new Uint8Array(parameter.buffer, parameter.byteOffset, parameter.byteLength));
  }
  const policyId = digest.digest("hex");
  const live = { calls: 0, changedOrder: 0, repeatedTrainingObservations: 0, unscorableRows: 0 };
  const proposeFromWeights = createPolicyProposer(model, (unscorableRows, changedOrder) => {
    live.unscorableRows += unscorableRows;
    if (changedOrder) live.changedOrder++;
  });

  const propose: SearchProposer = (snapshot, context, incumbent, strategic) => {
    live.calls++;
    const observation = context.observationJson;
    assert(observation);
    if (data.observations.has(observation)) live.repeatedTrainingObservations++;
    return proposeFromWeights(snapshot, context, incumbent, strategic);
  };

  return {
    propose,
    policyId,
    policyWeights: {
      stateWeights: model.stateWeights,
      actionWeights: model.actionWeights,
      output: model.output,
      bias: model.bias,
    },
    evidence: {
      settings: SETTINGS,
      trainingSettings: rankerTrainingSettings,
      objective: "Listwise cross-entropy to the highest incumbent search score in a wider strategic shortlist",
      featureVersion: FEATURE_VERSION,
      policyId,
      trainingOpenings: data.trainingOpenings,
      trainingDataSha256: data.trainingDataSha256,
      samples: data.samples.length,
      ...data.counts,
      gradientMaxAbsoluteError,
      agreementBefore,
      agreementAfter,
      epochCrossEntropy,
      live,
    },
  };
}

export async function prepareDistilled() {
  const { propose, policyId, policyWeights, evidence } = prepareDistilledPolicy();
  assert.equal(policyId, QUALIFIED_MODEL.policyId, "Qualified policy identity changed");
  const value = await prepareLearnedValue();
  assert.equal(value.modelId, QUALIFIED_MODEL.valueId, "Qualified value identity changed");
  const modelId = createHash("sha256").update(JSON.stringify([policyId, value.modelId])).digest("hex");
  assert.equal(modelId, QUALIFIED_MODEL.modelId, "Qualified model identity changed");
  const { settings, trainingSettings, objective, featureVersion, policyId: identity, live, ...training } = evidence;
  return {
    propose,
    evaluate: value.evaluate,
    modelId,
    policyWeights,
    valueCoefficients: value.evidence.coefficients,
    evidence: {
      settings,
      trainingSettings,
      objective,
      featureVersion,
      policyId: identity,
      valueId: value.modelId,
      ...training,
      value: value.evidence,
      live,
    },
  };
}
