// SPEC: _spec/ml-architecture-series.puml
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { LadderSideDriver } from "../../../packages/runtime/src/ladder/drivers";
import { gate } from "../../../packages/runtime/src/ladder/gate";
import { EXPERIMENT_OPENING_VERSION } from "../../../packages/runtime/src/ladder/openings";
import { runSchedule } from "../../../packages/runtime/src/ladder/runner";
import { schedule } from "../../../packages/runtime/src/ladder/schedule";
import { strategicDriver } from "../../../packages/runtime/src/ladder/strategic-script";
import { SEARCH_SCRIPT_ID, select, type SearchHooks } from "../search";
import { evaluationOpenings, openingManifest, PANEL_SETTINGS, type Trial } from "./panel";

type Nomination = SearchHooks & { modelId?: string; evidence: object };
type TrialConfig = {
  baseline: string;
  candidate: string;
  kind: "superior";
  marginElo: number;
  minFinishedUnits: number;
  maxCandidateAbortRate: number;
  level: number;
  bootstrap: number;
};

const implementations = {
  split: { file: "live-split-ranker.ts", exportName: "prepareLiveSplit" },
  staged: { file: "staged-plans.ts", exportName: "prepareStaged" },
  value: { file: "learned-value.ts", exportName: "prepareLearnedValue" },
  distilled: { file: "search-distillation.ts", exportName: "prepareDistilled" },
};

function driver(scriptId: string, hooks: SearchHooks = {}): LadderSideDriver {
  return {
    kind: "snapshot",
    scriptId,
    ...(hooks.propose ? { recipientObservation: true as const } : {}),
    plan(snapshot, ctx) {
      return { actions: select(snapshot, ctx, hooks).selected };
    },
  };
}

function measure(base: LadderSideDriver, elapsed: number[]): LadderSideDriver {
  assert(base.kind === "snapshot");
  return {
    ...base,
    async plan(snapshot, ctx) {
      const start = performance.now();
      const result = await base.plan(snapshot, ctx);
      elapsed.push(performance.now() - start);
      return result;
    },
  };
}

function timing(elapsed: readonly number[]) {
  const sorted = [...elapsed].sort((a, b) => a - b);
  return {
    count: sorted.length,
    meanMs: sorted.length === 0 ? 0 : sorted.reduce((sum, value) => sum + value, 0) / sorted.length,
    p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1] ?? 0,
  };
}

const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

async function declaration(trial: Trial, baseline: LadderSideDriver, candidate: LadderSideDriver, nomination: Nomination) {
  const config: TrialConfig = {
    baseline: baseline.scriptId,
    candidate: candidate.scriptId,
    kind: "superior",
    marginElo: 0,
    minFinishedUnits: PANEL_SETTINGS.pairedCount,
    maxCandidateAbortRate: 0,
    level: 0.95,
    bootstrap: 2000,
  };
  const files = [
    "compare.ts", "panel.ts", "../search.ts",
    "../../../packages/runtime/src/ladder/drivers.ts",
    "../../../packages/runtime/src/ladder/openings.ts",
    "../../../packages/runtime/src/ladder/record.ts",
    "../../../packages/runtime/src/ladder/runner.ts",
  ];
  if (trial !== "anchor") files.push(implementations[trial].file);
  if (trial === "split" || trial === "distilled") files.push("../ranker.ts");
  if (trial === "distilled") files.push(implementations.value.file);
  const sources = await Promise.all(files.map(async (file) => ({
    file,
    sha256: digest(await Bun.file(new URL(file, import.meta.url)).text()),
  })));
  const revision = Bun.spawnSync({
    cmd: ["git", "rev-parse", "HEAD"],
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
  });
  assert(revision.success, "Cannot identify the engine revision");
  return {
    version: "chess-coach.ml-architecture-series.v1",
    trial,
    config,
    modelId: nomination.modelId ?? null,
    settings: nomination.evidence,
    engineBaseCommit: revision.stdout.toString().trim(),
    sources,
    panel: openingManifest(),
  };
}

async function compare(trial: Trial, baseline: LadderSideDriver, candidate: LadderSideDriver, nomination: Nomination) {
  const declared = await declaration(trial, baseline, candidate, nomination);
  const predeclaration = json(declared);
  const receipts = fileURLToPath(new URL("./receipts", import.meta.url));
  mkdirSync(receipts, { recursive: true });
  const destination = mkdtempSync(join(receipts, `${trial}-`));
  await Bun.write(join(destination, "predeclaration.json"), predeclaration);
  console.log(`${trial} predeclared ${digest(predeclaration)} in ${destination}`);

  const cohort = evaluationOpenings(trial);
  const bySeed = new Map(cohort.map((entry) => [entry.seedIndex, entry.opening]));
  const ladder = schedule([baseline.scriptId, candidate.scriptId], {
    games: cohort.length,
    seeds: cohort.map(({ seedIndex }) => ({ seedIndex, split: "heldOut" })),
  });
  const baselineMs: number[] = [];
  const candidateMs: number[] = [];
  const started = performance.now();
  const records = await runSchedule(ladder, {
    scripts: {
      [baseline.scriptId]: measure(baseline, baselineMs),
      [candidate.scriptId]: measure(candidate, candidateMs),
    },
    openingSource: {
      version: EXPERIMENT_OPENING_VERSION,
      load(seedIndex) {
        const opening = bySeed.get(seedIndex);
        assert(opening);
        return structuredClone(opening);
      },
    },
    provenance: nomination.modelId ? { modelId: nomination.modelId } : undefined,
  });
  const counts = { wins: 0, draws: 0, losses: 0, aborts: 0 };
  const games = records.map((record) => {
    const colourOfCandidate = record.a === candidate.scriptId
      ? record.colourOfA
      : record.colourOfA === "w" ? "b" : "w";
    const outcome = record.status === "aborted" ? "aborts"
      : record.outcome?.draw ? "draws"
        : record.outcome?.winner === colourOfCandidate ? "wins" : "losses";
    counts[outcome] += 1;
    return {
      seedIndex: record.seedIndex,
      colourOfCandidate,
      outcome,
      turns: record.turns,
      abort: record.abort,
      historyTailDigest: record.integrity.historyTailDigest,
    };
  });
  const verdict = gate(records, declared.config);
  const evidence = {
    trial,
    predeclarationSha256: digest(predeclaration),
    counts,
    gate: verdict,
    timing: { baseline: timing(baselineMs), candidate: timing(candidateMs), wallMs: performance.now() - started },
    finalSettings: nomination.evidence,
    games,
  };
  await Bun.write(join(destination, "result.json"), json(evidence));
  console.log(json({ trial, counts, gate: verdict, timing: evidence.timing }));
}

if (import.meta.main) {
  const trial = Bun.argv[2];
  assert(Bun.argv.length === 3 && (trial === "anchor" || Object.hasOwn(implementations, trial ?? "")));
  if (trial === "anchor") {
    await compare(trial, strategicDriver, driver(SEARCH_SCRIPT_ID), { evidence: {} });
  } else {
    const identified = trial as keyof typeof implementations;
    const implementation = implementations[identified];
    const moduleUrl = new URL(implementation.file, import.meta.url).href;
    const exports: Record<string, () => Nomination | Promise<Nomination>> = await import(moduleUrl);
    const nomination = await exports[implementation.exportName]!();
    await compare(identified, driver(SEARCH_SCRIPT_ID), driver(`adjutant-search-${identified}`, nomination), nomination);
  }
}
