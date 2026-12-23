// SPEC: _spec/ml-expanded-learning.puml
import assert from "node:assert/strict";
import { planKey } from "../../../packages/contracts/src/plan";
import frozen from "../../../packages/starchess-ml/src/frozen-model.json";
import { decodeFrozenWeights } from "../../../packages/starchess-ml/src/model";
import { rankerForward, type RankerWeights } from "../../../packages/starchess-ml/src/ranker";
import { Ranker, epochOrders, policyBytes } from "../ranker";
import type { Example } from "./expanded-examples";

type Sample = Pick<Example, "input" | "targets">;

export function measure(weights: RankerWeights, examples: Example[]) {
  let top1 = 0, top4 = 0, adaptive = 0, adaptiveSlots = 0, proposed = 0, loss = 0, covered = 0, strategic = 0;
  for (const { targets, keys, input, choose, strategic: limit } of examples) {
    if (!targets.length) continue;
    covered++;
    strategic += Number(targets.some(i => i < limit));
    const { logits } = rankerForward(weights, input);
    const ranked = logits.map((_, i) => i).sort((a, b) => logits[b]! - logits[a]!);
    const selected = choose(logits).map(planKey);
    const wider = choose(logits, true).map(planKey);
    adaptiveSlots += wider.length;
    adaptive += Number(targets.some(i => wider.includes(keys[i]!)));
    top1 += Number(targets.includes(ranked[0]!));
    top4 += Number(targets.some(i => ranked.slice(0, 4).includes(i)));
    proposed += Number(targets.some(i => selected.includes(keys[i]!)));
    const peak = Math.max(...logits);
    const sum = logits.reduce((s, x) => s + Math.exp(x - peak), 0);
    loss += Math.log(sum) + peak - targets.reduce((s, i) => s + logits[i]!, 0) / targets.length;
  }
  return { decisions: examples.length, covered, strategic, top1, top4, proposed,
    retention: { covered, proposed, adaptive, adaptiveSlots }, dropped: covered - proposed,
    meanLoss: covered ? loss / covered : null };
}

export function fitVariants(
  { human, teacher, curriculum }: Record<"human" | "teacher" | "curriculum", Sample[]>,
  held: Record<"human" | "teacher", Example[]>,
  save: (name: string, bytes: Uint8Array) => void,
  progress: (stage: string, metrics: object) => void,
) {
  const base = decodeFrozenWeights(frozen);
  const retention: Record<string, object> = {};
  const evaluate = (name: string, weights: RankerWeights) => {
    const { retention: byHuman, ...human } = measure(weights, held.human);
    const { retention: byTeacher, ...teacher } = measure(weights, held.teacher);
    retention[name] = { human: byHuman, teacher: byTeacher };
    return { human, teacher };
  };
  const metrics: Record<string, object> = { frozen: evaluate("frozen", base) };
  const tactics = Array.from({ length: 5 }, () => curriculum).flat();
  const variants = { human, teacher: [...human, ...teacher], curriculum: [...human, ...tactics],
    combined: [...human, ...teacher, ...tactics] };
  for (const [name, training] of Object.entries(variants)) {
    const model = new Ranker();
    const blocks = Object.keys(base) as (keyof RankerWeights)[];
    for (const k of blocks) model[k].set(base[k]);
    const curve = [];
    for (const [epoch, order] of epochOrders(training.length).slice(0, 3).entries()) {
      let loss = 0;
      for (const i of order) {
        const { input, targets } = training[i]!;
        loss += model.train({ ...input, teacher: targets[(i + epoch) % targets.length]! });
      }
      assert(Number.isFinite(loss) && training.length, "Invalid training loss");
      curve.push(loss / training.length);
      progress(name + "-" + (epoch + 1), { ...metrics, curve });
    }
    for (const k of blocks) {
      const block = model[k];
      block.forEach((x, i) => { block[i] = (base[k][i]! + x) / 2; });
      assert(block.every(Number.isFinite));
    }
    save(name, policyBytes(model));
    metrics[name] = { samples: training.length, curve, ...evaluate(name, model) };
  }
  return { retention, metrics, frozenPolicy: frozen.policyId, epochs: 3, curriculumRepeats: 5, interpolation: 0.5 };
}
