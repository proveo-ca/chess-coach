// SPEC: _spec/ml-human-proxy.puml, _spec/ml-expanded-learning.puml
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { decodeObservation, type Observation } from "../../../packages/contracts/src";
import { FEATURE_VERSION } from "../../../packages/policy/src";
import { readBoundedCorpusFile } from "../../../packages/runtime/src/corpus";
import type { LadderSideDriver } from "../../../packages/runtime/src/ladder/drivers";
import { CC_MAX_LIVES, mapToPlacement, MAX_GAME_TURNS, type ScFenSnapshot, type ScPiece, type Square } from "../../../packages/starchess-core/src/engine";
import { decodePolicyBytes } from "../../../packages/starchess-ml/src/model";
import { encodePolicyPlans } from "../../../packages/starchess-ml/src/policy";
import { expandedPlans } from "../../../packages/starchess-ml/src/proposals";
import { encodeRankingInput, rankerForward, type RankerWeights, type RankingInput } from "../../../packages/starchess-ml/src/ranker";
import { policyBytes } from "../ranker";

const version = "starchess.human-proxy.v1";
const hash = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const identity = (bytes: Uint8Array, source: string) => hash(JSON.stringify([version, FEATURE_VERSION, source, hash(bytes)]));

export function saveHumanProxy(path: string, weights: RankerWeights, sourceSha256: string) {
  const bytes = policyBytes(weights);
  decodePolicyBytes(bytes);
  const modelId = identity(bytes, sourceSha256);
  writeFileSync(path, JSON.stringify({
    version, featureVersion: FEATURE_VERSION, sourceSha256, modelId, policyF64le: Buffer.from(bytes).toString("base64"),
  }) + "\n", { flag: "wx", mode: 0o600 });
  return modelId;
}

export async function loadHumanProxy(path: string) {
  const input = await readBoundedCorpusFile(path, 2 * 1024 * 1024);
  const saved = JSON.parse(new TextDecoder().decode(input));
  assert(saved?.version === version && saved.featureVersion === FEATURE_VERSION, "Unexpected proxy checkpoint");
  const { sourceSha256, policyF64le } = saved;
  assert(typeof sourceSha256 === "string" && /^[0-9a-f]{64}$/.test(sourceSha256) && typeof policyF64le === "string");
  const bytes = Buffer.from(policyF64le, "base64");
  assert(bytes.toString("base64") === policyF64le, "Invalid proxy encoding");
  const modelId = identity(bytes, sourceSha256);
  assert.equal(modelId, saved.modelId, "Proxy identity mismatch");
  return { modelId, sourceSha256, weights: decodePolicyBytes(bytes) };
}

export function proxyParent({ side, turn, cells, own, beliefs }: Observation) {
  const board = new Map<Square, ScPiece>();
  const fog = new Set<Square>();
  for (const cell of cells) {
    if (cell.visibility === "unknown") fog.add(cell.square);
    else if (cell.piece) board.set(cell.square, cell.piece);
  }
  const enemy = side === "w" ? "b" : "w";
  if (![...board.values()].some(piece => piece.color === enemy && piece.type === "k")) {
    const guess = [...beliefs.cc.dist].sort((a, b) => b.p - a.p).find(entry => fog.has(entry.square));
    const at = guess?.square ?? fog.values().next().value;
    assert(at, "Missing enemy Command Center hypothesis");
    board.set(at, { type: "k", color: enemy });
  }
  const bank = { w: 0, b: 0, [side]: own.minerals };
  const snapshot: ScFenSnapshot = {
    phase: "P", turn, placement: mapToPlacement(board), stored: bank,
    gas: { w: 0, b: 0, [side]: own.gas }, gasIncome: { w: own.gasIncome, b: own.gasIncome },
    ccLives: { w: CC_MAX_LIVES, b: CC_MAX_LIVES, [side]: own.ccLives },
    queue: { actions: [] }, siegedTanks: own.siegedTanks, mines: own.mines.map(at => ({ color: side, at })),
  };
  return { snapshot, bank };
}

export function proxyPool(observationJson: string) {
  const observation = decodeObservation(observationJson);
  const { side, turn, own } = observation;
  if (!own.ccLives || turn >= MAX_GAME_TURNS) return encodePolicyPlans([[]], side);
  const { snapshot, bank } = proxyParent(observation);
  const plans = expandedPlans(snapshot, { side, bank }, observationJson, [[]]);
  return encodePolicyPlans([[], ...plans], side);
}

export function rankProxy(weights: RankerWeights, input: RankingInput) {
  const { logits } = rankerForward(weights, input);
  assert(logits.length && logits.every(Number.isFinite), "Invalid proxy scores");
  return logits.map((_, i) => i).sort((a, b) => logits[b]! - logits[a]! || a - b);
}

export function proxyDriver(weights: RankerWeights): LadderSideDriver {
  return {
    scriptId: "human-proxy", kind: "recipient",
    plan({ observationJson, side }) {
      assert.equal(decodeObservation(observationJson).side, side, "Wrong proxy recipient");
      const pool = proxyPool(observationJson);
      const input = encodeRankingInput(observationJson, pool.map(entry => entry.row));
      const [first] = rankProxy(weights, input);
      return { actions: pool[first!]!.plan };
    },
  };
}
