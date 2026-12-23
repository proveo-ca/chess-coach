// SPEC: _spec/ml-human-proxy.puml
import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { initializeGame, seedGame } from "../../../packages/contracts/src/game-session";
import { EXPERIMENT_OPENING_VERSION } from "../../../packages/runtime/src/ladder/openings";
import { decodeLadderGame } from "../../../packages/runtime/src/ladder/record";
import { digest, makeRecord, matchHistoryFixture } from "../../../packages/runtime/tests/ladder-fixture";
import { repositoryScratch } from "../../../packages/runtime/tests/repository-scratch";
import { formatScFen, normalizeSnapGas } from "../../../packages/starchess-core/src";
import { loadFrozenModel } from "../../../packages/starchess-ml/src";
import { Ranker } from "../ranker";
import { proxyOpenings, proxySchedule, runProxyArena, summarizeProxyArena } from "./proxy-arena";

const panel = [50001, 50002].map(seedIndex => ({ seedIndex, identity: digest(String(seedIndex)) }));
const units = proxySchedule(panel);
const records = units.flatMap(unit => unit.games.map(({ colourOfA }) => makeRecord({
  unitId: unit.unitId, recordId: `${unit.unitId}:${colourOfA}`, a: unit.a, b: unit.b, colourOfA,
  seedIndex: unit.seed.seedIndex, openingVersion: EXPERIMENT_OPENING_VERSION,
  outcome: unit.seed.seedIndex === 50001 ? { winner: "w", draw: false } : { winner: null, draw: true },
})));

test("the proxy plays every opponent from identical positions with swapped colors", () => {
  expect(units.map(unit => unit.seed.seedIndex)).toEqual([50001, 50002, 50001, 50002, 50001, 50002, 50001, 50002]);
  expect(() => proxySchedule([panel[0]!, panel[0]!])).toThrow("Duplicate");
  const report = summarizeProxyArena(panel, records);
  expect(report).toMatchObject({ perspective: "Human Proxy", valid: true, games: 16, aborts: 0, fallbacks: 0 });
  expect(report.matchups.map(row => row.opponent)).toEqual(["Current Frozen", "New Training Weights", "Naive", "Strategic"]);
  for (const row of report.matchups) {
    expect(row.total).toMatchObject({ wins: 1, draws: 2, losses: 1 });
    expect(row.byColor.w).toMatchObject({ wins: 1, draws: 1, losses: 0 });
    expect(row.byColor.b).toMatchObject({ wins: 0, draws: 1, losses: 1 });
    expect(row.comparison).toMatchObject({ eloDiff: 0, finishedUnits: 2 });
  }
  const sweeps = records.map(r => ({ ...r, outcome: {
    winner: r.a === "human-proxy" ? r.colourOfA : r.colourOfA === "w" ? "b" as const : "w" as const, draw: false,
  } }));
  for (const row of summarizeProxyArena(panel, sweeps).matchups) {
    expect(row.comparison!.ci[0]).toBeGreaterThan(0);
  }
});

test("a missing half, abort or fallback cannot earn a proxy rating", () => {
  expect(() => summarizeProxyArena(panel, records.slice(1))).toThrow("Missing");
  const invalid = [
    { ...records[0]!, usedFallback: true },
    { ...records[1]!, status: "aborted" as const, outcome: null, abort: {
      side: "b" as const, reason: "timeout" as const, window: 1, code: null,
    } },
    ...records.slice(2),
  ];
  const report = summarizeProxyArena(panel, invalid);
  expect(report).toMatchObject({ valid: false, aborts: 1, fallbacks: 1 });
  expect(report.matchups.every(row => row.comparison === null)).toBe(true);
  expect(report.matchups[0]!.total).toMatchObject({ wins: 0, draws: 2, losses: 0, aborts: 1, fallbacks: 1 });
});

test("the Arena checks the history digest and skips its positions before pairing", async () => {
  const path = join(repositoryScratch("proxy-openings-"), "history.json");
  const game = matchHistoryFixture();
  const history = JSON.stringify({ games: [game] });
  writeFileSync(path, history);
  await expect(proxyOpenings(path, digest("other"), 1)).rejects.toThrow("mismatch");
  const [first] = await proxyOpenings(path, digest(history), 1);
  const snapshot = first!.opening.session.snapshot;
  const position = formatScFen(normalizeSnapGas({ ...snapshot, specialsUsed: snapshot.specialsUsed?.length ? [] : ["e2"] }));
  const changed = JSON.stringify({ games: [{ ...game, scfens: [position, ...game.scfens.slice(1)] }] });
  writeFileSync(path, changed);
  const [second] = await proxyOpenings(path, digest(changed), 1);
  expect(second!.identity).not.toBe(first!.identity);
  expect(second!.seedIndex).toBeGreaterThan(first!.seedIndex);
});

test("one final-turn opening runs all eight games with an observed proxy seat and distinct model IDs", async () => {
  const directory = repositoryScratch("proxy-arena-");
  const model = { modelId: digest("proxy"), sourceSha256: digest("source"), weights: new Ranker() };
  const candidate = { ...loadFrozenModel(), modelId: digest("candidate") };
  const { snapshot, bank } = initializeGame();
  const session = seedGame({ ...snapshot, turn: 44, ccLives: { w: 3, b: 2 } }, bank);
  const opening = { session, prologue: [], prologueWindows: 0 };
  const report = await runProxyArena(model, candidate, [{ ...panel[0]!, opening }], directory);
  expect(report).toMatchObject({ games: 8, valid: true, aborts: 0, fallbacks: 0 });
  expect(report.matchups.every(row => row.comparison === null)).toBe(true);
  const read = (file: string) => readFileSync(join(directory, file), "utf8");
  expect(JSON.parse(read("arena-manifest.json")).modelIds).toEqual({
    "human-proxy": model.modelId, "current-frozen": loadFrozenModel().modelId, "new-training-weights": candidate.modelId,
  });
  const games = read("arena-games.jsonl").trim().split("\n").map(decodeLadderGame);
  for (const game of games) {
    expect(game.windows).toBe(1);
    expect(game.perSide.w.scoreCalls + game.perSide.b.scoreCalls).toBe(1);
    expect(game.provenance.modelId).toBe(model.modelId);
  }
  expect(summarizeProxyArena(panel.slice(0, 1), games)).toEqual(JSON.parse(read("summary.json")));
});
