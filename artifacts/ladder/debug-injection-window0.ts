// Bounded debug: print the runner window-0 decision fields for the injected
// ML seat, so the ladder-ml injection pin can state the measured truth.
import { mlScript, portFromScorerFn } from "../../packages/runtime/src/ladder/ml-script";
import { runLadderGame } from "../../packages/runtime/src/ladder/runner";
import type { LadderRunnerConfig } from "../../packages/runtime/src/ladder/runner";
import type { PairedUnit } from "../../packages/runtime/src/ladder/schedule";

const MODEL_ID = "0".repeat(64);
const oneUnit = (a: string, b: string, seedIndex = 0): PairedUnit => {
  const [x, y] = [a, b].sort();
  return {
    unitId: `ladder:u:0:${x}|${y}:s${seedIndex}`,
    a: x!,
    b: y!,
    seed: { seedIndex, split: "train" },
    games: [{ colourOfA: "w" }, { colourOfA: "b" }],
  };
};
const passDriver = {
  kind: "snapshot" as const,
  scriptId: "b-pass",
  plan: () => ({ actions: [] }),
};

const port = portFromScorerFn((request) =>
  Array.from({ length: request.rows }, (_, index) => (index === request.rows - 1 ? 1 : -1)),
);
const config: LadderRunnerConfig = {
  scripts: {
    "a-ml": mlScript("a-ml", { port, modelId: MODEL_ID }),
    "b-pass": passDriver as never,
  },
  maxWindows: 1,
  probeTeacherOn: ["a-ml"],
  injectTeacherOn: ["a-ml"],
};
const record = await runLadderGame(oneUnit("a-ml", "b-pass"), 0, config);
const decision = record.decisions.find((entry) => entry.side === "w");
console.log(JSON.stringify({
  actionSet: record.provenance.actionSet,
  enumeratedCount: decision?.enumeratedCount,
  injectedCount: decision?.injectedCount,
  teacherRank: decision?.teacherRank ?? null,
  exactAgreement: decision?.exactAgreement,
  teacherKeyPresent: decision?.teacherKey != null,
  learnerEqualsTeacher: decision?.learnerKey === decision?.teacherKey,
}, null, 2));
