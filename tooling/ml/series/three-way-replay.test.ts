// SPEC: _spec/ml-three-way-ladder.puml
import { expect, test } from "bun:test";
import { parseHistoryExportText } from "../../../apps/starchess/src/app/historyExport";
import { seedGame } from "../../../packages/contracts/src/game-session";
import { causalBoard } from "../../../packages/contracts/tests/causal-fixture";
import type { LadderSideDriver } from "../../../packages/runtime/src/ladder/drivers";
import { EXPERIMENT_OPENING_VERSION } from "../../../packages/runtime/src/ladder/openings";
import { runLadderGame, type LadderReplayStep } from "../../../packages/runtime/src/ladder/runner";
import { schedule } from "../../../packages/runtime/src/ladder/schedule";
import { historyFromRecord, scOutcome } from "../../../packages/starchess-core/src/index";
import type { ScFenSnapshot } from "../../../packages/starchess-core/src/engine/index";
import { buildThreeWayReplay, encodeThreeWayReviewExport } from "./three-way-replay";

const ml = "adjutant-search-distilled";
const strategic = "adjutant-strategic";
const bank = { w: 2, b: 7 };
const unit = schedule([ml, strategic], { games: 1, seeds: [{ seedIndex: 1, split: "heldOut" }] }).units[0]!;
const options = { id: "test-ladder-replay", startedAt: "2026-12-06T13:00:00.000Z", endedAt: "2026-12-06T13:01:00.000Z", perspectiveScriptId: ml };

async function capture(snapshot: ScFenSnapshot, maxWindows?: number) {
  const pass = (scriptId: string): LadderSideDriver => ({ kind: "snapshot", scriptId, plan: () => ({ actions: [] }) });
  const steps: LadderReplayStep[] = [];
  const game = await runLadderGame(unit, 1, {
    scripts: { [ml]: pass(ml), [strategic]: pass(strategic) },
    openingSource: { version: EXPERIMENT_OPENING_VERSION, load: () => ({ session: seedGame(snapshot, bank), prologueWindows: 0, prologue: [] }) },
    onReplayStep: (step) => steps.push(step),
    maxWindows,
  });
  return { game, steps };
}

test("the Review importer preserves a packed terminal-opening chip and the actual script colors", async () => {
  const { game, steps } = await capture(causalBoard([["a1", "k", "w"], ["b1", "k", "b"]], { ccLives: { w: 2, b: 1 } }));
  expect(game.windows).toBe(0);
  const replay = buildThreeWayReplay(game, steps, options);
  const imported = parseHistoryExportText(encodeThreeWayReviewExport([replay], options.endedAt));
  expect(imported.ok).toBe(true);
  if (!imported.ok) throw new Error(imported.error);
  expect(imported.games).toEqual([replay]);
  expect(replay.playerColor).toBe("b");
  expect(replay.arenaPlayers).toEqual({ w: strategic, b: ml });
  expect(replay.result).toBe("loss");
  const history = historyFromRecord(imported.games[0]!);
  expect(history.settledResolves).toHaveLength(1);
  expect(history.settledResolves[0]?.events[0]?.phase).toBe("attack");
  expect(history.settledSnapshots.at(-1)?.stored).toEqual(bank);
  expect(scOutcome(history.settledSnapshots.at(-1)!)).toEqual({ winner: "w", draw: false });
});

test("the Review timeline omits unchanged opens and rejects truncated and aborted captures", async () => {
  const snapshot = causalBoard([["a1", "k", "w"], ["h8", "k", "b"]], { turn: 44 });
  const { game, steps } = await capture(snapshot);
  expect(steps.map((step) => step.kind)).toEqual(["start", "opened", "settled"]);
  const replay = buildThreeWayReplay(game, steps, options);
  expect(replay.packed.count).toBe(1);
  expect(replay.scfens).toHaveLength(2);
  expect(() => buildThreeWayReplay(game, steps.slice(0, -1), options)).toThrow("terminal snapshot");
  const wrongDigest = [...steps.slice(0, -1), { ...steps.at(-1)!, historyTailDigest: "other" }];
  expect(() => buildThreeWayReplay(game, wrongDigest, options)).toThrow("history digest changed");

  const aborted = await capture(snapshot, 0);
  expect(aborted.game.status).toBe("aborted");
  expect(() => buildThreeWayReplay(aborted.game, aborted.steps, options)).toThrow("requires a finished game");
});
