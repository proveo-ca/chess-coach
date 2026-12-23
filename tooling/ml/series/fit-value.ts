// SPEC: _spec/ml-challenger.puml
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { planKey } from "../../../packages/contracts/src/plan";
import { readBoundedCorpusFile } from "../../../packages/runtime/src/corpus";
import { mulberry32 } from "../../../packages/starchess-core/src";
import { CHANNELS, channels, probabilities, UNITS, VALUE_PARAMS, VALUE_VERSION, valueForward } from "../../../packages/starchess-ml/src/calibrated";
import { evaluatePosition } from "../../../packages/starchess-ml/src/evaluation";
import { loadFrozenModel } from "../../../packages/starchess-ml/src/model";
import { value } from "../../../packages/starchess-ml/src/search";
import type { ArenaFrame, CorpusGame } from "./arena-corpus";
import { forkData, type ForkRow } from "./forks";
import { readVerifiedCorpus } from "./plan-audit";

export type Game = Pick<CorpusGame, "winner" | "frames">;
export const digest = (input: unknown) => createHash("sha256").update(JSON.stringify(input)).digest("hex");
export function splitFamilies(games: CorpusGame[]) {
  const seeds = [...new Set(games.map(g => g.seed))].sort((a, b) => a - b);
  assert(seeds.length >= 5);
  const held = new Set(seeds.filter((_, i) => i % 5 === 4));
  const validation = games.filter(g => held.has(g.seed));
  const training = games.filter(g => !held.has(g.seed));
  const keys = new Set(training.map(g => digest([g.frames[0]!.snapshot, g.frames[0]!.bank])));
  for (const g of validation) assert(!keys.has(digest([g.frames[0]!.snapshot, g.frames[0]!.bank])), "Overlapping opening");
  return { validation, training, seeds };
}

function inputs({ snapshot, bank }: ArenaFrame) {
  const v = evaluatePosition(snapshot, bank, "w");
  const frozen = loadFrozenModel().evaluate(snapshot, bank, "w", value(snapshot, bank, "w"));
  return { x: channels(snapshot, bank, "w"), material: (v.components.supply + v.components.bank) / 1000,
    fixed: v.total / 1000, frozen: frozen / 10 };
}

export function examples(games: Game[]) {
  return games.flatMap(({ frames, winner }) => frames.map(frame => ({
    ...inputs(frame), label: winner === "w" ? 0 : winner === "b" ? 2 : 1,
  })));
}

type Row = ReturnType<typeof examples>[number];
type Baseline = "material" | "fixed" | "frozen";
const bases: Baseline[] = ["material", "fixed", "frozen"];

export function fitValue(train: Row[], start?: readonly number[], epochs = 18, initialRate = start ? 0.003 : 0.012) {
  assert(train.length > 0);
  assert(Number.isFinite(initialRate) && initialRate > 0);
  const rng = mulberry32(63748);
  const w = start ? [...start] : Array.from({ length: VALUE_PARAMS }, () => (rng() - 0.5) * 0.45);
  const order = train.slice();
  const scales = { material: [1, -1], fixed: [1, -1], frozen: [1, -1] };
  const losses = [];
  for (let epoch = 0; epoch < epochs; epoch++) {
    const rate = initialRate / (1 + epoch / 4);
    let total = 0;
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [order[i], order[j]] = [order[j]!, order[i]!];
    }
    for (const row of order) {
      const { hidden, p } = valueForward(w, row.x);
      total -= Math.log(Math.max(p[row.label]!, 1e-12));
      const gradient = (v: number[]) => [v[0]! - v[2]! - (1 - row.label), v[1]! - Number(row.label === 1)] as const;
      const [ds, dd] = gradient(p);
      for (const k of bases) {
        const scale = scales[k];
        const [a, b] = gradient(probabilities(scale[0]! * row[k], scale[1]!));
        scale[0] -= rate * a * row[k];
        scale[1] -= rate * b;
      }
      w[VALUE_PARAMS - 1] -= rate * dd;
      for (let h = 0; h < UNITS; h++) {
        const s = CHANNELS * UNITS + h, d = s + UNITS, y = hidden[h]!;
        const dy = (ds * w[s]! + 2 * y * dd * w[d]!) * (1 - y * y);
        w[s] -= rate * ds * y;
        w[d] -= rate * dd * y * y;
        for (let f = 0; f < CHANNELS; f++) w[f * UNITS + h] -= rate * dy * row.x[f]!;
      }
    }
    losses.push(total / order.length);
  }
  assert(w.every(Number.isFinite));
  return { weights: w, scales, losses };
}

export function validateValue(rows: Row[], model: ReturnType<typeof fitValue>) {
  assert(rows.length);
  return Object.fromEntries([...bases, "network" as const].map(k => {
    let brier = 0, nll = 0, correct = 0;
    for (const row of rows) {
      const p = k === "network" ? valueForward(model.weights, row.x).p :
        probabilities(row[k] * model.scales[k][0]!, model.scales[k][1]!);
      brier += p.reduce((sum, q, i) => sum + (q - Number(i === row.label)) ** 2, 0);
      nll -= Math.log(Math.max(p[row.label]!, 1e-12));
      correct += Number(p.indexOf(Math.max(...p)) === row.label);
    }
    return [k, { brier: brier / rows.length, nll: nll / rows.length, accuracy: correct / rows.length }];
  }));
}

export function branchOrdering(rows: ForkRow[], weights: number[]) {
  const score = (row: ForkRow, white: boolean) => {
    const next = row.frames[1]!;
    const { p } = valueForward(weights, inputs(next).x);
    return [row.immediate, (white ? 1 : -1) * (p[0]! - p[2]!)];
  };
  let base: ForkRow | undefined, fixed = 0, network = 0, pairs = 0;
  for (const row of rows) {
    if (row.branch === "recorded") { base = row; continue; }
    if (!base || base.score === row.score || !base.frames[1] || !row.frames[1]) continue;
    const diff = Math.sign(row.score - base.score);
    const white = planKey(base.frames[0]!.w) !== planKey(row.frames[0]!.w);
    assert(white !== (planKey(base.frames[0]!.b) !== planKey(row.frames[0]!.b)));
    const [a, b] = score(base, white), [c, d] = score(row, white);
    fixed += Number(Math.sign(c! - a!) === diff);
    network += Number(Math.sign(d! - b!) === diff);
    pairs++;
  }
  return { pairs, fixed, network };
}

export async function checkedForks(directory: string, split: "training" | "validation") {
  const meta = JSON.parse(new TextDecoder().decode(await readBoundedCorpusFile(directory + "/summary.json", 65536)));
  const { digest: hash, rows } = await forkData(directory, split);
  assert.equal(hash, meta.results.find((r: { split: string }) => r.split === split)?.digest, "Fork checksum mismatch");
  return { rows, id: meta.id, hash };
}

export async function loadValue(file: string) {
  const saved = JSON.parse(new TextDecoder().decode(await readBoundedCorpusFile(file, 65536)));
  const { weights, id } = saved;
  assert(Array.isArray(weights) && weights.length === VALUE_PARAMS && weights.every(Number.isFinite));
  assert.equal(digest([VALUE_VERSION, weights]), id);
  return { weights: weights as number[], id: String(id) };
}

if (import.meta.main) {
  const dir = mkdtempSync(".cache/ml/value-");
  console.log(dir);
  const { training, validation, seeds } = splitFamilies(await readVerifiedCorpus(Bun.argv[2]!));
  const train = examples(training), test = examples(validation);
  const model = fitValue(train);
  const calibration = validateValue(test, model);
  const forks = await checkedForks(Bun.argv[3]!, "validation");
  const ordering = branchOrdering(forks.rows, model.weights);
  const id = digest([VALUE_VERSION, model.weights]);
  const report = { id, train: train.length, test: test.length, seeds, training: training.length, validation: validation.length,
    calibration, ordering, ...model };
  writeFileSync(dir + "/value.json", JSON.stringify(report, null, 2), { mode: 0o600 });
  console.log({ id, calibration, ordering, train: train.length, test: test.length });
}
