// SPEC: _spec/ladder-gate.puml
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { buildCoverageCorpus } from "./coverage";
import { BC_TRAIN_SEED_FLOOR, bcCampaign } from "./bc-campaign";
import type { LadderSideDriver } from "./drivers";
import { agreementGate, gate } from "./gate";
import type { LadderGateKind } from "./gate";
import { hashScorer, mlScript } from "./ml-script";
import { rate } from "./rating";
import { runSchedule } from "./runner";
import { schedule } from "./schedule";
import { NAIVE_SCRIPT_ID, STRATEGIC_SCRIPT_ID, naiveDriver, strategicDriver } from "./strategic-script";

const SYNTHETIC_SCRIPT_ID = "policy-argmax-synthetic";
const SYNTHETIC_MODEL_ID = createHash("sha256").update(SYNTHETIC_SCRIPT_ID).digest("hex");
/** v2 action-space variant: the hoisted strategic teacher's committed plan joins the ML action set. */
const SYNTHETIC_INJECTED_SCRIPT_ID = "policy-argmax-synthetic-injected";
const SYNTHETIC_INJECTED_MODEL_ID = createHash("sha256").update(SYNTHETIC_INJECTED_SCRIPT_ID).digest("hex");
const syntheticScriptIds = new Set([SYNTHETIC_SCRIPT_ID, SYNTHETIC_INJECTED_SCRIPT_ID]);

const USAGE = `usage: ladder <command> [options]

  gate        run a paired strength gate and write receipts
    --baseline <id>       opponent script id (adjutant-naive | adjutant-strategic)
    --candidate <id>      script under test (adjutant-naive | adjutant-strategic | ${SYNTHETIC_SCRIPT_ID} | ${SYNTHETIC_INJECTED_SCRIPT_ID})
    --games <n>           paired units (each unit = both colours on one opening)
    --seeds <n>           held-out opening seeds (seedIndex 0..n-1)
    --kind <superior|non-inferior>
    --margin <elo>        predeclared Elo bar
    --min-units <n>       minimum finished units (default 20)
    --max-abort-rate <r>  candidate abort ceiling 0..1 (default 0.10)
    --bootstrap <n>       CI iterations (default 2000)
    --max-windows <n>     defensive cap per game (default 64)
    --budget <ms>         ML planning budget (default 10000; full-candidate v2 request validation dominates window cost)
    --out <dir>           receipt directory

  agreement   run a behaviour-cloning agreement gate
    --candidate <id>      probed script under test (${SYNTHETIC_INJECTED_SCRIPT_ID} injects the teacher plan as a candidate row)
    --threshold <r>      predeclared exact-agreement bar 0..1
    --baseline <id>       opponent (default adjutant-naive)
    --games <n> --seeds <n> --split <train|heldOut|all> (default heldOut)
    --min-windows <n>     (default 200) --bootstrap <n> --max-windows <n>
    --budget <ms>         ML planning budget (default 10000, like the gate:
                          request validation dominates full-candidate cost)
    --out <dir>

  coverage    measure strategic-plan coverage of the ML action space
    --games <n>          units per seed
    --seeds <n>          opening seeds
    --max-windows <n>    (default 64)
    --out <dir>           prints overall + committed-plan coverage
                          (committed-with-injection is total by construction)

  bc           run the BC pilot: predeclare → untrained floor → harvest → train → held-out gates
    --train-seeds <n>    train seed count, seedIndex 100..100+n-1 (default 40)
    --units <n>          games per train seed (default 1)
    --windows-per-episode <n>  covered windows per episode, 1..64 (default 32)
    --episodes <n>       episode cap, 1..512 (default 40; one episode per
                        harvested game — the native caps windows per episode)
    --max-windows <n>     harvest cap per game (default 45)
    --heldout-seeds <n>   held-out seed count, seedIndex 0..n-1 (default 20)
    --agreement-bar <r>  predeclared agreement CI lower bound (default 0.30)
    --strength-margin <elo>  predeclared non-inferior margin (default 100)
    --min-units <n>      (default 20)   --min-windows <n> (default 200)
    --bootstrap <n>      (default 2000) --budget <ms> (default 10000)
    --skip-diagnostic    skip the injected-strength diagnostic run
    --no-match-history   exclude the retained human-vs-strategic winner
                        post-reference (on by default per the operator
                        directive of 2026-12-03)
    --out <dir>          (default artifacts/ladder/bc-pilot)

exit codes: 0 pass · 1 fail · 2 inconclusive · 3 usage/config/campaign error`;

export class LadderUsageError extends Error {
  constructor(message: string) {
    super(`${message}\n${USAGE}`);
    this.name = "LadderUsageError";
  }
}

const failUsage = (message: string): never => {
  throw new LadderUsageError(message);
};

class FlagReader {
  private readonly flags: string[];
  constructor(argv: readonly string[]) {
    this.flags = [...argv];
  }
  has(name: string): boolean {
    return this.flags.includes(name);
  }
  read(name: string): string {
    const index = this.flags.indexOf(name);
    if (index === -1 || index + 1 >= this.flags.length) failUsage(`missing value for ${name}`);
    return this.flags[index + 1]!;
  }
  optional(name: string, fallback: string): string {
    return this.has(name) ? this.read(name) : fallback;
  }
  int(name: string, fallback?: number, minimum = 0): number {
    const raw = this.optional(name, fallback === undefined ? "" : String(fallback));
    if (!/^\d+$/.test(raw)) failUsage(`${name} must be a non-negative integer`);
    const value = Number.parseInt(raw, 10);
    if (value < minimum) failUsage(`${name} must be >= ${minimum}`);
    return value;
  }
  number(name: string, fallback: number): number {
    const raw = this.optional(name, String(fallback));
    const value = Number(raw);
    if (!Number.isFinite(value)) failUsage(`${name} must be a finite number`);
    return value;
  }
}

const buildScripts = (): Record<string, LadderSideDriver> => ({
  [NAIVE_SCRIPT_ID]: naiveDriver,
  [STRATEGIC_SCRIPT_ID]: strategicDriver,
  [SYNTHETIC_SCRIPT_ID]: mlScript(SYNTHETIC_SCRIPT_ID, {
    port: hashScorer(7),
    modelId: SYNTHETIC_MODEL_ID,
  }),
  [SYNTHETIC_INJECTED_SCRIPT_ID]: mlScript(SYNTHETIC_INJECTED_SCRIPT_ID, {
    port: hashScorer(7),
    modelId: SYNTHETIC_INJECTED_MODEL_ID,
  }),
});

const requireScript = (scripts: Record<string, LadderSideDriver>, id: string): string => {
  if (!scripts[id]) failUsage(`unknown script id: ${id}`);
  return id;
};

/** Baselines are the shipped omniscient scripts; synthetic ML ids are candidates only. */
const requireBaseline = (id: string): string => {
  if (id !== NAIVE_SCRIPT_ID && id !== STRATEGIC_SCRIPT_ID) {
    failUsage(`--baseline must be ${NAIVE_SCRIPT_ID} | ${STRATEGIC_SCRIPT_ID}, got ${id}`);
  }
  return id;
};

const splitOf = (raw: string): "train" | "heldOut" | "all" => {
  if (raw === "train") return "train";
  if (raw === "heldOut") return "heldOut";
  if (raw === "all") return "all";
  return failUsage(`--split must be train|heldOut|all, got ${raw}`);
};

const kindOf = (raw: string): LadderGateKind => {
  if (raw === "superior") return "superior";
  if (raw === "non-inferior") return "non-inferior";
  return failUsage(`--kind must be superior|non-inferior, got ${raw}`);
};

const seedPlan = (count: number, split: "train" | "heldOut" = "heldOut") =>
  Array.from({ length: count }, (_, seedIndex) => ({ seedIndex, split }));

const writeJson = (path: string, value: unknown): void => {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
};

export const ladderCli = async (argv: readonly string[]): Promise<number> => {
  const command = argv[0];
  if (command !== "gate" && command !== "agreement" && command !== "coverage" && command !== "bc") {
    failUsage("unknown command");
  }
  const flags = new FlagReader(argv.slice(1));
  const out = flags.optional("--out", "artifacts/ladder");
  mkdirSync(out, { recursive: true });
  const scripts = buildScripts();

  if (command === "bc") {
    const trainSeedCount = flags.int("--train-seeds", 40, 1);
    if (trainSeedCount > 1000) failUsage("--train-seeds must be <= 1000");
    const units = flags.int("--units", 1, 1);
    if (units > 64) failUsage("--units must be <= 64");
    const windowsPerEpisode = flags.int("--windows-per-episode", 32, 1);
    if (windowsPerEpisode > 64) failUsage("--windows-per-episode must be <= 64");
    const episodeCount = flags.int("--episodes", 40, 1);
    if (episodeCount > 512) failUsage("--episodes must be <= 512 (one episode per harvested game; the native caps windows per episode, not episode count)");
    const maxWindows = flags.int("--max-windows", 45, 1);
    if (maxWindows > 64) failUsage("--max-windows must be <= 64");
    const heldOutCount = flags.int("--heldout-seeds", 20, 1);
    if (heldOutCount > BC_TRAIN_SEED_FLOOR) failUsage(`--heldout-seeds must be <= ${BC_TRAIN_SEED_FLOOR} (held-out lives below the train floor)`);
    const agreementBar = flags.number("--agreement-bar", 0.30);
    if (!(agreementBar >= 0 && agreementBar <= 1)) failUsage("--agreement-bar must be within 0..1");
    const strengthMargin = flags.number("--strength-margin", 100);
    if (!(strengthMargin >= 0)) failUsage("--strength-margin must be >= 0");
    const minUnits = flags.int("--min-units", 20, 1);
    const minWindows = flags.int("--min-windows", 200, 1);
    const bootstrap = flags.int("--bootstrap", 2000, 1);
    const budget = flags.int("--budget", 10_000, 1);
    const baseDir = fileURLToPath(new URL("../../../../target/debug/", import.meta.url));
    const bcOut = flags.has("--out") ? flags.read("--out") : "artifacts/ladder/bc-pilot";
    const receipt = await bcCampaign({
      trainSeeds: Array.from({ length: trainSeedCount }, (_, index) => BC_TRAIN_SEED_FLOOR + index),
      units,
      maxWindows,
      windowsPerEpisode,
      episodes: episodeCount,
      heldOutSeeds: Array.from({ length: heldOutCount }, (_, index) => index),
      bins: {
        channel: `${baseDir}policy-channel`,
        score: `${baseDir}policy-score`,
        initialize: `${baseDir}examples/initial-record`,
      },
      bars: {
        agreementThreshold: agreementBar,
        strengthMarginElo: strengthMargin,
        minFinishedUnits: minUnits,
        minWindows,
        bootstrap,
        level: 0.95,
        maxCandidateAbortRate: 0.10,
      },
      budgetMs: budget,
      skipInjectedDiagnostic: flags.has("--skip-diagnostic"),
      out: bcOut,
      // Operator post-reference (2026-12-03): the retained human-vs-strategic
      // corpora are reference label sources by directive — on unless disabled.
      matchHistoryPaths: flags.has("--no-match-history")
        ? null
        : [
            fileURLToPath(new URL("../../../../_work/gpu-owner-recovery/runs/host-canonical-r4-source-1/offline-reference-proposal-1/corpus-inputs-1/inputs/reference/starchess-match-history-20260929-203446.json", import.meta.url)),
            fileURLToPath(new URL("../../../../artifacts/ladder/corpus/starchess-match-history-20261202-220030.json", import.meta.url)),
          ],
    });
    process.stdout.write(
      `bc: p1=${receipt.p1.verdict} p2=${receipt.p2.verdict} p3=${receipt.p3.trigger}` +
        ` covered=${receipt.corpus.coveredWindows}/${receipt.corpus.windows}` +
        ` eloDiff untrained=${receipt.untrainedEloDiff ?? "n/a"} trained=${receipt.trainedEloDiff ?? "n/a"}` +
        ` checkpoint=${receipt.checkpoint.recordSha256.slice(0, 16)}\n`,
    );
    return receipt.exitCode;
  }

  if (command === "coverage") {
    const games = flags.int("--games", 1, 1);
    const seeds = flags.int("--seeds", 1, 1);
    const maxWindows = flags.int("--max-windows", 64, 1);
    const { report } = await buildCoverageCorpus({
      seeds: Array.from({ length: seeds }, (_, index) => index),
      units: games,
      maxWindows,
    });
    writeJson(`${out}/report.json`, report);
    process.stdout.write(
      `coverage: positions=${report.positions} plans=${report.overall.plans} exact=${report.overall.exactCoverage.toFixed(3)} signature=${report.overall.signatureCoverage.toFixed(3)}` +
        ` committed=${report.committed.plans} committed-exact=${(report.committed.plans === 0 ? 0 : report.committed.exactPresent / report.committed.plans).toFixed(3)} committed-with-injection=${(report.committed.plans === 0 ? 0 : report.committed.exactWithInjection / report.committed.plans).toFixed(3)}` +
        ` committed-rows=${report.committed.injectableRows}/${report.committed.plans}\n`,
    );
    return 0;
  }

  if (command === "agreement") {
    const candidate = requireScript(scripts, flags.read("--candidate"));
    const baseline = requireBaseline(requireScript(scripts, flags.optional("--baseline", NAIVE_SCRIPT_ID)));
    const threshold = flags.number("--threshold", 0);
    if (!(threshold >= 0 && threshold <= 1)) failUsage("--threshold must be within 0..1");
    const games = flags.int("--games", 1, 1);
    const seeds = flags.int("--seeds", 1, 1);
    const split = splitOf(flags.optional("--split", "heldOut"));
    const minWindows = flags.int("--min-windows", 200, 1);
    const bootstrap = flags.int("--bootstrap", 2000, 1);
    const maxWindows = flags.int("--max-windows", 64, 1);
    const budget = flags.int("--budget", 10_000, 1);
    // The "all" filter ignores labels, but every seed record still needs a
    // concrete split — default it to heldOut.
    const plan = schedule([candidate, baseline], {
      games,
      seeds: seedPlan(seeds, split === "all" ? "heldOut" : split),
    });
    const records = await runSchedule(plan, {
      scripts,
      maxWindows,
      mlBudgetMs: budget,
      probeTeacherOn: [candidate],
      injectTeacherOn: candidate === SYNTHETIC_INJECTED_SCRIPT_ID ? [candidate] : [],
      provenance: {
        modelId: syntheticScriptIds.has(candidate) ? (candidate === SYNTHETIC_INJECTED_SCRIPT_ID ? SYNTHETIC_INJECTED_MODEL_ID : SYNTHETIC_MODEL_ID) : "none",
        scorerKind: syntheticScriptIds.has(candidate) ? "synthetic" : "none",
        policyMode: "argmax",
      },
    });
    const verdict = agreementGate(records, { candidate, threshold, split, minWindows, bootstrap });
    writeFileSync(`${out}/records.jsonl`, records.map((record) => JSON.stringify(record)).join("\n") + "\n", "utf8");
    writeJson(`${out}/verdict.json`, verdict);
    process.stdout.write(`decision=${verdict.decision} exit=${verdict.exitCode} reason=${verdict.reason}\n`);
    return verdict.exitCode;
  }

  const baseline = requireBaseline(requireScript(scripts, flags.read("--baseline")));
  const candidate = requireScript(scripts, flags.read("--candidate"));
  const kind = kindOf(flags.optional("--kind", "non-inferior"));
  const margin = flags.number("--margin", 40);
  if (!(margin >= 0)) failUsage("--margin must be >= 0");
  const games = flags.int("--games", 1, 1);
  const seeds = flags.int("--seeds", 1, 1);
  const minUnits = flags.int("--min-units", 20, 1);
  const maxAbortRate = flags.number("--max-abort-rate", 0.10);
  if (!(maxAbortRate >= 0 && maxAbortRate <= 1)) failUsage("--max-abort-rate must be within 0..1");
  const bootstrap = flags.int("--bootstrap", 2000, 1);
  const maxWindows = flags.int("--max-windows", 64, 1);
  const budget = flags.int("--budget", 10_000, 1);
  const plan = schedule([baseline, candidate], { games, seeds: seedPlan(seeds) });
  const records = await runSchedule(plan, {
    scripts,
    maxWindows,
    mlBudgetMs: budget,
    injectTeacherOn: candidate === SYNTHETIC_INJECTED_SCRIPT_ID ? [candidate] : [],
    provenance: {
      modelId: syntheticScriptIds.has(candidate) ? (candidate === SYNTHETIC_INJECTED_SCRIPT_ID ? SYNTHETIC_INJECTED_MODEL_ID : SYNTHETIC_MODEL_ID) : "none",
      scorerKind: syntheticScriptIds.has(candidate) ? "synthetic" : "none",
      policyMode: "argmax",
    },
  });
  const rating = rate(records, { bootstrap });
  const verdict = gate(records, {
    baseline,
    candidate,
    kind,
    marginElo: margin,
    bootstrap,
    minFinishedUnits: minUnits,
    maxCandidateAbortRate: maxAbortRate,
  });
  writeFileSync(`${out}/records.jsonl`, records.map((record) => JSON.stringify(record)).join("\n") + "\n", "utf8");
  writeJson(`${out}/rating.json`, rating);
  writeJson(`${out}/verdict.json`, verdict);
  process.stdout.write(`decision=${verdict.decision} exit=${verdict.exitCode} reason=${verdict.reason}\n`);
  return verdict.exitCode;
};

if (import.meta.url === `file://${process.argv[1]}`) {
  ladderCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      process.stderr.write(error instanceof LadderUsageError ? `${error.message}\n` : `${String(error)}\n`);
      process.exitCode = 3;
    },
  );
}
