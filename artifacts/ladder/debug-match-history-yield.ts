// Bounded debug: measure the match-history winner-reference yield from the
// retained human-vs-strategic corpus (operator post-reference directive).
import { readFileSync } from "node:fs";
import { harvestMatchHistoryWinners } from "../../packages/runtime/src/ladder/match-history";
import type { MatchHistoryGame } from "../../packages/runtime/src/ladder/match-history";

const path = "_work/gpu-owner-recovery/runs/host-canonical-r4-source-1/offline-reference-proposal-1/corpus-inputs-1/inputs/reference/starchess-match-history-20260929-203446.json";
const history = JSON.parse(readFileSync(path, "utf8")) as { games: MatchHistoryGame[] };
const { windows, report } = harvestMatchHistoryWinners(history.games);
console.log(JSON.stringify({ ...report, perGame: undefined }, null, 2));
for (const row of report.perGame) {
  console.log(`game ${row.game} (${row.winner}): windows=${row.windows} covered=${row.covered} truncatedAt=${row.truncatedAt ?? "full"}`);
}
