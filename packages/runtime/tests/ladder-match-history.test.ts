// SPEC: _spec/ladder-gate.puml, _spec/ml-architecture-series.puml
import { expect, test } from "bun:test";
import { truncateSync, writeFileSync } from "node:fs";
import { enumerateCandidates } from "@chess-coach/policy";
import { readBoundedCorpusFile } from "../src/corpus";
import { injectedCandidateRow } from "../src/ladder/candidate-row";
import { ladderCli } from "../src/ladder/cli";
import {
  MATCH_HISTORY_SEED_BASE,
  MAX_CORPUS_FILE_BYTES,
  MAX_CORPUS_PLIES,
  harvestMatchHistoryWinners,
  isMatchHistoryGame,
  replayMatchHistoryGame,
  type MatchHistoryGame,
} from "../src/ladder/match-history";
import { planKey } from "../src/ladder/plan-key";
import { matchHistoryFixture } from "./ladder-fixture";
import { repositoryScratch } from "./repository-scratch";

const chipGame: MatchHistoryGame = {
  result: "win",
  playerColor: "w",
  scfens: [
    "SCFEN|8/8/8/8/8/8/8/Kk6|21|32|P|G:33:33|B:5:5|Q:w:;b:",
    "SCFEN|8/8/8/8/8/8/8/Kk6|21|21|P|G:33:33|B:5:5|Q:w:;b:",
    "SCFEN|8/8/8/8/8/8/8/Kk6|22|21|P|G:00:33|B:8:8|Q:w:;b:",
    "SCFEN|8/8/8/8/8/8/8/Kk6|23|10|O|G:33:33|B:8:8|Q:w:;b:",
  ],
  resolves: [{ queue: [] }, { queue: [] }, { queue: [] }],
};

test("opening damage and the terminal hit consume replay entries while a genuine pass yields a label", () => {
  const plies: number[] = [];
  const replay = replayMatchHistoryGame(chipGame, (parent, plans, ply) => {
    plies.push(ply);
    expect(parent.phase).toBe("opened");
    expect(parent.snapshot.ccLives).toEqual({ w: 2, b: 1 });
    expect(parent.recipients.w.observation.own.ccLives).toBe(2);
    expect(plans).toEqual({ w: [], b: [] });
  });
  expect(plies).toEqual([1]);
  expect(replay).toMatchObject({ truncatedAt: null, automatic: 2, session: { phase: "terminal" } });
  const { report, windows } = harvestMatchHistoryWinners([chipGame]);
  expect(report).toMatchObject({ truncatedGames: 0, windows: 1 });
  expect(windows[0]).toMatchObject({ window: 1, teacherActions: [] });
});

test("replay checks each opening event and rejects actions or extra records after a terminal hit", () => {
  const { scfens, resolves } = chipGame;
  const corrupted = [
    { ...chipGame, resolves: [{ queue: [{ color: "w" }] }, ...resolves.slice(1)] },
    { ...chipGame, scfens: [scfens[0]!, scfens[0]!, ...scfens.slice(2)] },
    { ...chipGame, resolves: [...resolves, { queue: [] }], scfens: [...scfens, scfens[3]!] },
    { ...chipGame, scfens: [...scfens.slice(0, 3), scfens[2]!] },
  ];
  const { report } = harvestMatchHistoryWinners(corrupted);
  expect(report.perGame.map(game => [game.truncatedAt, game.windows])).toEqual([[0, 0], [1, 0], [3, 1], [3, 1]]);
});

test("malformed actions and invalid openings are isolated from later games", () => {
  const game = matchHistoryFixture();
  const malformed = { ...game, resolves: [{ queue: [null] }, { queue: [] }] };
  expect(isMatchHistoryGame(malformed)).toBe(false);
  const { report } = harvestMatchHistoryWinners([
    { ...game, scfens: ["bad opening", ...game.scfens.slice(1)] },
    { ...game, resolves: [{ queue: [{ color: "x" }] }, { queue: [] }] },
    { ...game, resolves: [{ queue: [{ color: "b", kind: "unknown" }] }, { queue: [] }] },
    game,
  ]);
  expect(report.perGame.map(entry => entry.truncatedAt)).toEqual([0, 0, 0, null]);
  expect(report.windows).toBe(2);
  expect(() => replayMatchHistoryGame(game, () => { throw new Error("training failure"); })).toThrow("training failure");
});

test("winner windows are deterministic and label both player and opponent wins", () => {
  const games = [matchHistoryFixture(), matchHistoryFixture("loss"), matchHistoryFixture("draw")];
  const { windows, report } = harvestMatchHistoryWinners(games, MATCH_HISTORY_SEED_BASE + 1000);
  expect(report).toMatchObject({ games: 3, winnerGames: 2, drawGamesExcluded: 1, truncatedGames: 0, windows: 4 });
  expect(windows.map(({ side, seedIndex }) => [side, seedIndex])).toEqual([
    ["w", 10000], ["w", 10000], ["b", 10001], ["b", 10001],
  ]);
  expect(report.coveredWindows).toBeGreaterThan(0);
  expect(report.coveredWindows + report.notCoveredWindows).toBe(windows.length);
  for (const window of windows) {
    if (window.teacherRank === null) continue;
    const keys = enumerateCandidates(window.observationJson).candidates.map(({ actions }) => planKey(actions));
    expect(keys.indexOf(window.teacherKey)).toBe(window.teacherRank);
    expect(injectedCandidateRow(window.teacherActions, window.side)).not.toBeNull();
  }
  expect(harvestMatchHistoryWinners(games, MATCH_HISTORY_SEED_BASE + 1000)).toEqual({ windows, report });
});

test("a replay mismatch keeps preceding labels and records the first divergent turn", () => {
  const game = matchHistoryFixture();
  const [initial, expected, final] = game.scfens;
  expect(initial).not.toBe(expected);
  const mismatch = { ...game, scfens: [initial!, initial!, final!] };
  const { report, windows } = harvestMatchHistoryWinners([mismatch]);
  expect(report.truncatedGames).toBe(1);
  expect(report.perGame[0]).toMatchObject({ truncatedAt: 1, windows: 1 });
  expect(windows).toHaveLength(1);
});

test("the history bound admits 256 recorded plies and skips oversized or malformed records", () => {
  const game = matchHistoryFixture();
  const atCap = {
    ...game,
    scfens: Array<string>(MAX_CORPUS_PLIES + 1).fill(game.scfens[0]!),
    resolves: Array.from({ length: MAX_CORPUS_PLIES }, () => ({ queue: [] })),
  };
  const oversized = {
    ...atCap,
    scfens: [...atCap.scfens, game.scfens[0]!],
    resolves: [...atCap.resolves, { queue: [] }],
  };
  const { report, windows } = harvestMatchHistoryWinners([atCap, oversized, { ...game, scfens: [] }]);
  expect(MAX_CORPUS_PLIES).toBe(256);
  expect(report).toMatchObject({ winnerGames: 1, malformedGamesSkipped: 2, truncatedGames: 1 });
  expect(windows).toHaveLength(1);
});

test("the BC CLI rejects missing or contradictory history inputs before starting a campaign", async () => {
  await expect(ladderCli(["bc", "--match-history", "--out", "unused"])).rejects.toThrow("missing path for --match-history");
  await expect(ladderCli(["bc", "--match-history", "match-history.json", "--no-match-history"])).rejects.toThrow("conflicts with");
  await expect(ladderCli(["bc", "--out", "--match-history", "match-history.json"])).rejects.toThrow("missing value for --out");
});

test("the corpus reader rejects oversized files and directories", async () => {
  const root = repositoryScratch("history-input-");
  const large = `${root}/large.json`;
  writeFileSync(large, "");
  truncateSync(large, MAX_CORPUS_FILE_BYTES + 1);
  await expect(readBoundedCorpusFile(large, MAX_CORPUS_FILE_BYTES)).rejects.toThrow("Corpus: FILE_BOUND");
  await expect(readBoundedCorpusFile(root, MAX_CORPUS_FILE_BYTES)).rejects.toThrow("Corpus: FILE_BOUND");
});
