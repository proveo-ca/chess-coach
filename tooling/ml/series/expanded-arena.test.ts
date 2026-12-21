// SPEC: _spec/ml-expanded-learning.puml
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { EXPERIMENT_OPENING_VERSION } from "../../../packages/runtime/src/ladder/openings";
import type { PairedUnit } from "../../../packages/runtime/src/ladder/schedule";
import { makeRecord } from "../../../packages/runtime/tests/ladder-fixture";
import { loadFrozenModel } from "../../../packages/starchess-ml/src";
import {
  expandedSchedule, gateManifest, screenManifest, summarizeExpandedScreen, summarizeGate, variants,
  verifyExpandedQualification,
} from "./expanded-arena";
import { digest } from "./fit-value";
import { openings, write } from "./population";
import { pairedDelta } from "./qualify";

const entries = Array.from({ length: 24 }, (_, seedIndex) => ({ seedIndex, identity: digest(seedIndex) }));
const modelIds = {
  frozen: loadFrozenModel().modelId, expanded: digest("expanded"), human: digest("human"), teacher: digest("teacher"),
  curriculum: digest("curriculum"), combined: digest("combined"), adaptive: digest("adaptive"), full: digest("full"),
};

function records(units: PairedUnit[], model: (unit: PairedUnit) => string) {
  const provenance = makeRecord().provenance;
  return units.flatMap(unit => unit.games.map(({ colourOfA }) => makeRecord({
    a: unit.a, b: unit.b, colourOfA, seedIndex: unit.seed.seedIndex, unitId: unit.unitId,
    recordId: unit.unitId + ":" + colourOfA, openingVersion: EXPERIMENT_OPENING_VERSION,
    provenance: { ...provenance, modelId: model(unit) },
  })));
}

const screenId = (u: PairedUnit) => modelIds[(u.a === "frozen" ? u.b : u.a) as keyof typeof modelIds];
const units = expandedSchedule(entries);
const rows = records(units, screenId);

test("all seven arms play both colors on identical starts and the diagnostic comparator cannot advance", () => {
  expect(rows).toHaveLength(336);
  for (const id of variants) {
    const matches = units.filter(u => [u.a, u.b].includes(id));
    expect(matches.map(u => u.seed.seedIndex)).toEqual(entries.map(e => e.seedIndex));
    for (const match of matches) expect(match.games.map(g => g.colourOfA)).toEqual(["w", "b"]);
  }
  const strongComparator = rows.map(r => r.a === "expanded" ? { ...r, outcome: { winner: r.colourOfA, draw: false } } : r);
  const report = summarizeExpandedScreen(entries, strongComparator);
  expect(report.selected).toBe("human");
  expect(report.comparisons[0]).toMatchObject({ id: "expanded", wins: 48, score: 1, losses: 0 });
  expect(report.deltas[0]).toMatchObject({ id: "human", baseline: "expanded", delta: -0.5, ci: [-0.5, -0.5] });
  expect(report.deltas.find(d => d.id === "full" && d.baseline === "combined")).toMatchObject({ delta: 0, ci: [0, 0] });
  const edge = rows.map(r => r.b === "teacher" && r.seedIndex === 0 && r.colourOfA === "w"
    ? { ...r, outcome: { winner: null, draw: true } } : r);
  const improvement = summarizeExpandedScreen(entries, edge);
  expect(improvement.selected).toBe("teacher");
  expect(improvement.comparisons.find(r => r.id === "teacher")).toMatchObject({ wins: 24, draws: 1, losses: 23, points: 24.5 });
  expect(improvement.deltas.find(d => d.id === "teacher" && d.baseline === "human")?.delta).toBe(0.5 / 48);
}, 15000);

test("invalid pairs, outcomes, aborts and silent fallbacks stop selection", () => {
  expect(() => expandedSchedule([...entries.slice(1), entries[1]!])).toThrow();
  expect(() => summarizeExpandedScreen(entries, rows.slice(1))).toThrow();
  expect(() => summarizeExpandedScreen(entries, [...rows.slice(1), rows[1]!])).toThrow();
  const head = rows[0]!;
  for (const invalid of [
    { ...head, outcome: { winner: null, draw: false } },
    { ...head, status: "aborted" as const, outcome: null },
    { ...head, usedFallback: true },
    { ...head, perSide: { ...head.perSide, w: { ...head.perSide.w, fallbacks: 1 } } },
  ]) expect(() => summarizeExpandedScreen(entries, [invalid, ...rows.slice(1)])).toThrow();
});

test("Naive requires a lower paired bound strictly above minus five percentage points", () => {
  const compare = (lostPairs: number) => {
    const games = Array.from({ length: 50 }, (_, seedIndex) =>
      ["challenger", "frozen"].flatMap(a => (["w", "b"] as const).map(colourOfA => {
        const losesWhite = a === "challenger" && seedIndex < lostPairs && colourOfA === "w";
        return makeRecord({ seedIndex, a, b: "naive", colourOfA,
          outcome: { winner: losesWhite ? "b" : "w", draw: false } });
      }))).flat();
    return pairedDelta(games, "naive");
  };
  expect(compare(1)).toMatchObject({ ci: [-0.03, 0], pass: true });
  expect(compare(2)).toMatchObject({ ci: [-0.05, 0], pass: false });
  expect(compare(3)).toMatchObject({ ci: [-0.07, 0], pass: false });
});

test("reconstructs the screen, qualification, challenger identity and scores from bounded evidence", async () => {
  mkdirSync(".cache/ml", { recursive: true });
  const dir = mkdtempSync(".cache/ml/expanded-arena-fixture-");
  try {
    const excluded = new Set<string>();
    const warmup = openings(81000, 1, excluded)[0]!;
    const development = openings(91000, 24, excluded);
    const heldOut = openings(92000, 200, excluded);
    const inputs = { modelIds, warmup, heldOut: digest(heldOut), source: digest("history"), training: digest("training"),
      proxy: digest("proxy"), population: digest("population"), previousScreen: digest("old"), previousGate: digest("gate") };
    expect(() => screenManifest({ ...inputs, modelIds: { ...modelIds, human: modelIds.full } }, development)).toThrow();
    const screen = screenManifest(inputs, development);
    const devRows = records(screen.units, screenId);
    expect(() => gateManifest(screen, digest(devRows), "human", heldOut.slice(1))).toThrow();
    const manifest = gateManifest(screen, digest(devRows), "human", heldOut);
    const games = records(manifest.units, u => [u.a, u.b].includes("challenger") ? modelIds.human : modelIds.frozen);
    const head = games[0]!;
    expect(() => summarizeGate(manifest, [{ ...head, provenance: { ...head.provenance, modelId: modelIds.full } },
      ...games.slice(1)])).toThrow();
    expect(summarizeGate(manifest, [{ ...head, usedFallback: true }, ...games.slice(1)])).toMatchObject({
      valid: false, strengthPass: false, fallbacks: 1,
    });
    write(dir + "/manifest.json", manifest);
    write(dir + "/screen.json", { manifest: screen, rows: devRows });
    const summary = summarizeGate(manifest, games);
    write(dir + "/summary.json", summary);
    const width = Math.ceil(games.length / manifest.workers);
    for (let i = 0; i < manifest.workers; i++) {
      const slice = games.slice(i * width, (i + 1) * width);
      writeFileSync(dir + "/games-" + i + ".jsonl", slice.map(g => JSON.stringify(g)).join("\n"), { mode: 0o600 });
    }
    const result = await verifyExpandedQualification(dir);
    expect(result.summary).toMatchObject({ games: 1800, valid: true, strengthPass: false, selection: "human",
      direct: { wins: 200, draws: 0, losses: 200, score: 0.5, finishedUnits: 200 } });
    writeFileSync(dir + "/summary.json", JSON.stringify({ ...summary, strengthPass: true }));
    await expect(verifyExpandedQualification(dir)).rejects.toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 90000);
