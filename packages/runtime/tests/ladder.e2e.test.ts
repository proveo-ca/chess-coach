// SPEC: _spec/ladder-gate.puml
import { expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { decodeLadderGame, deterministicCore } from "../src/ladder/record";
import { gate } from "../src/ladder/gate";
import { hashScorer, mlScript } from "../src/ladder/ml-script";
import { ladderCli } from "../src/ladder/cli";
import { rate } from "../src/ladder/rating";
import { runSchedule } from "../src/ladder/runner";
import { schedule } from "../src/ladder/schedule";
import { naiveDriver, strategicDriver } from "../src/ladder/strategic-script";

const SYNTHETIC_MODEL_ID = "0".repeat(64);

test("schedule → run → rate → gate with real heuristic games", async () => {
  const scripts = {
    "adjutant-naive": naiveDriver,
    "adjutant-strategic": strategicDriver,
    "policy-argmax-synthetic": mlScript("policy-argmax-synthetic", {
      port: hashScorer(11),
      modelId: SYNTHETIC_MODEL_ID,
    }),
  };
  const plan = schedule(["adjutant-naive", "adjutant-strategic"], {
    games: 1,
    seeds: [{ seedIndex: 0, split: "heldOut" }],
  });
  const records = await runSchedule(plan, { scripts });
  expect(records).toHaveLength(2);
  expect(records.every((record) => record.status === "finished")).toBe(true);

  const rating = rate(records, { bootstrap: 20 });
  expect(rating.entries).toHaveLength(2);
  expect(rating.excluded.abortedGames).toBe(0);

  const verdict = gate(records, {
    baseline: "adjutant-naive",
    candidate: "adjutant-strategic",
    kind: "non-inferior",
    marginElo: 400,
    minFinishedUnits: 1,
    bootstrap: 20,
  });
  expect(["pass", "fail", "inconclusive"]).toContain(verdict.decision);
  expect(verdict.exitCode).toBe(
    verdict.decision === "pass" ? 0 : verdict.decision === "fail" ? 1 : 2,
  );
  expect(Number.isFinite(verdict.statistic)).toBe(true);

  const rerun = await runSchedule(plan, { scripts });
  expect(rerun.map(deterministicCore)).toEqual(records.map(deterministicCore));
}, 60_000);

test("the CLI gate command writes receipts and exits with the verdict code", async () => {
  const out = "artifacts/ladder/selfcheck-e2e";
  rmSync(out, { recursive: true, force: true });
  const code = await ladderCli([
    "gate",
    "--baseline",
    "adjutant-strategic",
    "--candidate",
    "policy-argmax-synthetic",
    "--games",
    "1",
    "--seeds",
    "1",
    "--kind",
    "non-inferior",
    "--margin",
    "0",
    "--min-units",
    "1",
    "--bootstrap",
    "20",
    "--max-windows",
    "2",
    "--out",
    out,
  ]);
  expect(existsSync(`${out}/verdict.json`)).toBe(true);
  expect(existsSync(`${out}/rating.json`)).toBe(true);
  expect(existsSync(`${out}/records.jsonl`)).toBe(true);
  const verdict = JSON.parse(readFileSync(`${out}/verdict.json`, "utf8"));
  expect(verdict.version).toBe("chess-coach.ladder-gate.v1");
  // The synthetic ML seat aborts at the defensive window cap, so no unit has
  // both halves finished: the gate must say inconclusive, never a draw.
  expect(verdict.decision).toBe("inconclusive");
  expect(verdict.exitCode).toBe(2);
  expect(code).toBe(2);
  const lines = readFileSync(`${out}/records.jsonl`, "utf8").trim().split("\n");
  expect(lines).toHaveLength(2);
  for (const line of lines) {
    const record = decodeLadderGame(line);
    expect(record.status).toBe("aborted");
    expect(record.abort?.reason).toBe("progress-cap");
    expect(record.provenance.scorerKind).toBe("synthetic");
    expect(record.perSide.w.scoreCalls + record.perSide.b.scoreCalls).toBe(2);
  }
}, 60_000);

test("the CLI agreement command writes a verdict receipt", async () => {
  const out = "artifacts/ladder/agreement-e2e";
  rmSync(out, { recursive: true, force: true });
  const code = await ladderCli([
    "agreement",
    "--candidate",
    "adjutant-strategic",
    "--threshold",
    "0",
    "--games",
    "1",
    "--seeds",
    "1",
    "--min-windows",
    "1",
    "--bootstrap",
    "20",
    "--max-windows",
    "2",
    "--out",
    out,
  ]);
  expect(code).toBe(0);
  const verdict = JSON.parse(readFileSync(`${out}/verdict.json`, "utf8"));
  expect(verdict.decision).toBe("pass");
  expect(verdict.statistic).toBeGreaterThanOrEqual(0);
  expect(verdict.finishedUnits).toBe(2);
}, 60_000);

test("the CLI agreement command injects the teacher plan for the injected script id", async () => {
  const out = "artifacts/ladder/agreement-injected-e2e";
  rmSync(out, { recursive: true, force: true });
  const code = await ladderCli([
    "agreement",
    "--candidate",
    "policy-argmax-synthetic-injected",
    "--threshold",
    "0",
    "--games",
    "1",
    "--seeds",
    "1",
    "--min-windows",
    "1",
    "--bootstrap",
    "20",
    "--max-windows",
    "2",
    "--budget",
    "30000",
    "--out",
    out,
  ]);
  expect([0, 1, 2]).toContain(code);
  const lines = readFileSync(`${out}/records.jsonl`, "utf8").trim().split("\n");
  expect(lines.length).toBeGreaterThanOrEqual(1);
  let sawInjectedDecision = false;
  for (const line of lines) {
    const record = decodeLadderGame(line);
    expect(record.provenance.actionSet).toBe("enumerated+injected");
    expect(record.provenance.modelId).not.toBe("none");
    for (const decision of record.decisions) {
      expect(decision.injectedCount).toBeDefined();
      if (decision.injectedCount === 1) sawInjectedDecision = true;
    }
  }
  // The canonical opening windows enumerate to capacity, so the teacher plan
  // lands as the injected row at least once across both colour halves.
  expect(sawInjectedDecision).toBe(true);
}, 60_000);

test("the CLI coverage command writes a report receipt", async () => {
  const out = "artifacts/ladder/coverage-e2e";
  rmSync(out, { recursive: true, force: true });
  const code = await ladderCli([
    "coverage",
    "--games",
    "1",
    "--seeds",
    "1",
    "--max-windows",
    "2",
    "--out",
    out,
  ]);
  expect(code).toBe(0);
  const report = JSON.parse(readFileSync(`${out}/report.json`, "utf8"));
  expect(report.version).toBe("chess-coach.ladder-coverage.v1");
  expect(report.positions).toBe(4);
  expect(report.enumerationVersion).toBe("chess-coach.enumeration.v1");
  expect(report.committed.plans).toBe(4);
  expect(report.committed.exactWithInjection).toBe(4);
  expect(report.committed.exactPresent).toBeLessThanOrEqual(4);
  expect(report.committed.injectableRows).toBe(4);
}, 30_000);
