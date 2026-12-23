// SPEC: _spec/ml-expanded-learning.puml
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { planKey } from "../../../packages/contracts/src/plan";
import type { FrozenMlModel } from "../../../packages/starchess-ml/src";
import { ADAPTIVE_SEARCH, createPolicyProposer, searchWidth } from "../../../packages/starchess-ml/src/policy";
import { EXPANDED_PROPOSAL_COUNT, type expandedPlans } from "../../../packages/starchess-ml/src/proposals";
import { rankerForward, type RankerWeights } from "../../../packages/starchess-ml/src/ranker";
import { historyExamples, type Example } from "./expanded-examples";
import { loadExpandedModels } from "./expanded-model";
import { digest } from "./fit-value";
import { read, write } from "./population";
import { readSplit } from "./train-sequence";

const { minimum, maximum } = ADAPTIVE_SEARCH;
const calibration = { version: "starchess.search-width.v1", precision: 100000, retention: 0.95 };
const fixed8 = () => maximum;

function boundary(scores: readonly number[], urgent: boolean) {
  if (urgent) return 0;
  if (scores.length < minimum) return Infinity;
  const gap = scores[minimum - 2]! - scores[minimum - 1]!;
  return Math.round(gap * calibration.precision) / calibration.precision;
}

export function calibratedWidth(cutoff: number): typeof searchWidth {
  assert(Number.isFinite(cutoff) && cutoff >= 0, "Invalid search cutoff");
  return (scores, urgent) => boundary(scores, urgent) <= cutoff ? maximum : minimum;
}

export function widthModels(full: FrozenMlModel, cutoff: number, learned: typeof expandedPlans, sequenceId: string) {
  const weights = full.policyWeights;
  assert(full.expanded && full.adaptive && weights, "Expected the expanded adaptive policy");
  assert.match(sequenceId, /^[a-f0-9]{64}$/);
  const variant = (config: object, width: typeof searchWidth, additions?: typeof expandedPlans) => {
    const options = { expanded: true, adaptive: true, width, additions };
    return { ...full, ...options, modelId: digest([calibration.version, full.modelId, config]),
      propose: createPolicyProposer(weights, undefined, options) };
  };
  return {
    adaptive: full,
    fixed8: variant({ slots: maximum }, fixed8),
    calibrated: variant({ ...calibration, cutoff }, calibratedWidth(cutoff)),
    learned: variant({ sequenceId }, searchWidth, learned),
  };
}

type Decision = { gap: number; adaptive: number; narrow: number; wide: number; rank: number };

export function widthDecision(weights: RankerWeights, { input, choose, keys, targets }: Example): Decision {
  assert(targets.length);
  const { logits } = rankerForward(weights, input);
  let gap = Infinity;
  let adaptive: number = minimum;
  const plans = choose(logits, true, (scores, urgent) => {
    gap = boundary(scores, urgent);
    adaptive = searchWidth(scores, urgent);
    return maximum;
  });
  const rank = plans.findIndex(plan => targets.some(i => keys[i] === planKey(plan)));
  const wide = plans.length;
  return { gap, adaptive: Math.min(wide, adaptive), narrow: Math.min(minimum, wide), wide,
    rank: rank === -1 ? Infinity : rank + 1 };
}

export function fitCutoff(training: Decision[]) {
  const hits = training.filter(row => row.rank <= row.wide);
  assert(hits.length, "No retained training targets");
  const gaps = hits.map(row => row.rank <= row.narrow ? 0 : row.gap).sort((a, b) => a - b);
  const cutoff = gaps[Math.ceil(gaps.length * calibration.retention) - 1]!;
  assert(Number.isFinite(cutoff));
  return cutoff;
}

export function compareWidths(rows: Decision[], cutoff: number) {
  assert(rows.length);
  const measure = (width: (row: Decision) => number) => {
    let retained = 0, slots = 0;
    const distribution: Record<number, number> = {};
    for (const row of rows) {
      const n = width(row);
      distribution[n] = (distribution[n] ?? 0) + 1;
      slots += n;
      retained += Number(row.rank <= n);
    }
    return { positions: rows.length, retained, slots, meanSlots: slots / rows.length, distribution };
  };
  return {
    fixed4: measure(row => row.narrow), fixed8: measure(row => row.wide),
    adaptive: measure(row => row.adaptive), calibrated: measure(row => row.gap <= cutoff ? row.wide : row.narrow),
  };
}

if (import.meta.main) {
  const [path, trained] = Bun.argv.slice(2);
  assert(path && trained, "Expected history and expanded training directory");
  const { training, validation, source } = await readSplit(path);
  const report = JSON.parse(await read(trained + "/summary.json"));
  assert.equal(report.source, source);
  const windows = [...training, ...validation].reduce((n, row) => n + row.decisions.length, 0);
  assert(training.length && validation.length && windows * EXPANDED_PROPOSAL_COUNT <= 850_000);
  const { full } = await loadExpandedModels(trained);
  const dir = mkdtempSync(".cache/ml/search-width-");
  console.log(dir);
  const collect = (entries: typeof training) => entries.flatMap((entry, i) => {
    if (i % 10 === 0) console.log("Projecting game", i + 1, "of", entries.length);
    return historyExamples([entry]).teacher.map(item => widthDecision(full.policyWeights, item));
  });
  const train = collect(training);
  assert.equal(train.length, report.training.teacher);
  const cutoff = fitCutoff(train);
  const fit = { ...calibration, source, modelId: full.modelId, cutoff, training: compareWidths(train, cutoff) };
  write(dir + "/fit.json", fit);
  console.log(JSON.stringify(fit));
  const held = collect(validation);
  assert.equal(held.length, report.validation.teacher);
  const summary = { ...fit, validation: compareWidths(held, cutoff) };
  write(dir + "/summary.json", summary);
  console.log(JSON.stringify(summary));
}
