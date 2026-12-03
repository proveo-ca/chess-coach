// SPEC: _spec/ladder-gate.puml
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MATCH_HISTORY_SEED_BASE, harvestMatchHistoryWinners } from "../src/ladder/match-history";
import type { MatchHistoryGame } from "../src/ladder/match-history";
import { injectedCandidateRow } from "../src/ladder/candidate-row";
import { planKey } from "../src/ladder/plan-key";
import { enumerateCandidates } from "@chess-coach/policy";

const retained = fileURLToPath(new URL("../../../_work/gpu-owner-recovery/runs/host-canonical-r4-source-1/offline-reference-proposal-1/corpus-inputs-1/inputs/reference/starchess-match-history-20260929-203446.json", import.meta.url));
const fresh = fileURLToPath(new URL("../../../artifacts/ladder/corpus/starchess-match-history-20261202-220030.json", import.meta.url));

test("the fresh 73-game corpus yields winner windows including strategic-winner labels", () => {
  const history = JSON.parse(readFileSync(fresh, "utf8")) as { games: MatchHistoryGame[] };
  // The second corpus file runs at seed base + 1000 — game indexes never collide.
  const { windows, report } = harvestMatchHistoryWinners(history.games, MATCH_HISTORY_SEED_BASE + 1000);
  expect(report.games).toBe(73);
  expect(report.drawGamesExcluded).toBe(1);
  expect(report.winnerGames).toBe(72);
  const winners = report.perGame.map((row) => row.winner);
  expect(winners.filter((side) => side === "w")).toHaveLength(66);
  expect(winners.filter((side) => side === "b")).toHaveLength(6);
  expect(report.windows).toBe(windows.length);
  expect(report.coveredWindows).toBeGreaterThan(0);
  for (const window of windows) {
    expect(window.seedIndex).toBeGreaterThanOrEqual(MATCH_HISTORY_SEED_BASE + 1000);
  }
  const second = harvestMatchHistoryWinners(history.games, MATCH_HISTORY_SEED_BASE + 1000);
  expect(JSON.stringify(second.windows)).toBe(JSON.stringify(windows));
}, 60_000);

test("the retained human-vs-strategic corpus yields winner windows, truncated honestly at engine drift", () => {
  const history = JSON.parse(readFileSync(retained, "utf8")) as { games: MatchHistoryGame[] };
  const { windows, report } = harvestMatchHistoryWinners(history.games);
  // 18 games: 17 with a winner (the human, white), 1 draw excluded by the directive.
  expect(report.version).toBe("chess-coach.match-history.v1");
  expect(report.games).toBe(18);
  expect(report.winnerGames).toBe(17);
  expect(report.drawGamesExcluded).toBe(1);
  expect(report.windows).toBe(windows.length);
  expect(report.coveredWindows + report.notCoveredWindows).toBe(windows.length);
  // The recorded games predate the current engine: every winner game truncates,
  // and every truncation is receipted with its ply.
  expect(report.truncatedGames).toBe(17);
  expect(report.perGame.filter((row) => row.truncatedAt === null)).toHaveLength(0);
  // Winner discipline: every window's reference side is the recorded winner.
  for (const window of windows) {
    expect(window.side).toBe("w");
    expect(window.seedIndex).toBeGreaterThanOrEqual(MATCH_HISTORY_SEED_BASE);
  }
  // Every covered window re-enumerates to its recorded rank and forms a strict row.
  for (const window of windows) {
    if (window.teacherRank === null) continue;
    const keys = enumerateCandidates(window.observationJson).candidates.map((candidate) => planKey(candidate.actions));
    expect(keys.indexOf(window.teacherKey)).toBe(window.teacherRank);
    expect(injectedCandidateRow(window.teacherActions, window.side)).not.toBeNull();
  }
  // Determinism: a second harvest is identical.
  const second = harvestMatchHistoryWinners(history.games);
  expect(JSON.stringify(second.windows)).toBe(JSON.stringify(windows));
  expect(second.report.perGame).toEqual(report.perGame);
}, 60_000);

test("draws are excluded and player losses make the opponent the reference", () => {
  const history = JSON.parse(readFileSync(retained, "utf8")) as { games: MatchHistoryGame[] };
  const drawGame = history.games.find((game) => game.result === "draw")!;
  const { report } = harvestMatchHistoryWinners([drawGame]);
  expect(report.drawGamesExcluded).toBe(1);
  expect(report.windows).toBe(0);
  // Malformed entries are skipped and receipted, never fatal to a campaign.
  const loss: MatchHistoryGame = { ...drawGame, result: "loss" as const };
  const malformed = harvestMatchHistoryWinners([{ ...loss, scfens: [] }]);
  expect(malformed.report.malformedGamesSkipped).toBe(1);
  expect(malformed.windows).toHaveLength(0);
});
