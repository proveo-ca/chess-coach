// SPEC: _spec/ml-expanded-learning.puml
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readBoundedCorpusFile } from "../../../packages/runtime/src/corpus";
import { expandedPolicy, trainedArms, type Arm, type ExpandedCheckpoint } from "../../../packages/starchess-ml/src/expanded";
import { loadFrozenModel } from "../../../packages/starchess-ml/src/model";
import { expandedModel } from "./ablation";
import { digest } from "./fit-value";
import { read } from "./population";

export async function expandedCheckpoints(dir: string) {
  const summary = JSON.parse(await read(dir + "/summary.json", 1024 * 1024));
  assert(summary.stage === "complete" && /^[a-f0-9]{64}$/.test(summary.source), "Incomplete training report");
  const training = digest(summary);
  const checkpoint = (arm: Arm, weights: string): ExpandedCheckpoint => ({ variant: "expanded-v2", arm, training, weights });
  const tensors = {} as Record<typeof trainedArms[number], string>;
  for (const arm of trainedArms) {
    const bytes = await readBoundedCorpusFile(dir + "/" + arm + ".bin", 681472);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), summary.sha256[arm], "Wrong training tensor");
    tensors[arm] = Buffer.from(bytes).toString("base64");
  }
  return {
    expanded: { variant: "expanded" as const },
    human: checkpoint("human", tensors.human),
    teacher: checkpoint("teacher", tensors.teacher),
    curriculum: checkpoint("curriculum", tensors.curriculum),
    combined: checkpoint("combined", tensors.combined),
    adaptive: checkpoint("adaptive", ""),
    full: checkpoint("full", tensors.combined),
  };
}

export async function loadExpandedModels(dir: string) {
  const data = await expandedCheckpoints(dir);
  return {
    frozen: loadFrozenModel(), expanded: expandedModel(),
    human: await expandedPolicy(data.human), teacher: await expandedPolicy(data.teacher),
    curriculum: await expandedPolicy(data.curriculum), combined: await expandedPolicy(data.combined),
    adaptive: await expandedPolicy(data.adaptive), full: await expandedPolicy(data.full),
  };
}
