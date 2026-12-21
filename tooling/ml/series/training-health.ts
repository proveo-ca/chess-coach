// SPEC: _spec/ml-architecture-series.puml
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FROZEN_MODEL_ID } from "../../../packages/starchess-ml/src/model";
import { rankerTrainingSettings } from "../ranker";
import type { runTrainingArena } from "./training-arena";
import { renderHealth } from "./training-report";

const coverage = () => ({ decisions: 0, original: 0, expanded: 0, injected: 0, excluded: 0 });
export type Coverage = ReturnType<typeof coverage>;
export type Validation = {
  decisions: number;
  proposed: number;
  scored: number;
  selected: number;
  originalSelected: number;
  expandedFrozenSelected: number;
};
export type EpochMetrics = {
  loss: number;
  validationLoss: number;
  naturalHits: number;
  naturalCount: number;
  injectedHits: number;
  injectedCount: number;
};

export class TrainingHealth {
  stage = "Reading history";
  status: "running" | "failed" | "complete" = "running";
  failure?: string;
  startedAt = new Date().toISOString();
  elapsedSeconds = 0;
  sourceSha256 = "";
  parentModelId = FROZEN_MODEL_ID;
  modelId?: string;
  settings = rankerTrainingSettings;
  inputGames = 0;
  draws = 0;
  duplicates = 0;
  verifiedGames = 0;
  automaticEvents = 0;
  holdoutGames = 0;
  player = coverage();
  opponent = coverage();
  epochs: EpochMetrics[] = [];
  finalLoss: number[] = [];
  validation?: Validation;
  requestedPairs = 0;
  completedPairs = 0;
  arena?: Awaited<ReturnType<typeof runTrainingArena>>;

  publish(directory: string, stage: string) {
    this.stage = stage;
    this.elapsedSeconds = Math.round((Date.now() - Date.parse(this.startedAt)) / 1000);
    const write = (name: string, contents: string) => {
      const path = join(directory, name);
      writeFileSync(path + ".partial", contents, { mode: 0o600 });
      renameSync(path + ".partial", path);
    };
    write("health.json", JSON.stringify(this, null, 2) + "\n");
    write("health.html", renderHealth(this));
    console.log(`[${this.elapsedSeconds}s] ${stage}`);
  }
}
