// SPEC: _spec/ml-three-way-ladder.puml
import { strict as assert } from "node:assert";
import type { LadderGameRecord, LadderReplayStep } from "../../../packages/runtime/src/ladder/runner";
import {
  formatScFen,
  normalizeSnapGas,
  packResolves,
  scOutcome,
  scsanOf,
  type EndScTurnResult,
  type PackedResolves,
  type ScFenSnapshot,
  type StarChessColor,
} from "../../../packages/starchess-core/src/index";

export type ThreeWayReviewGame = {
  id: string;
  startedAt: string;
  endedAt: string;
  result: "win" | "loss" | "draw";
  map: "eclipse";
  playerColor: StarChessColor;
  arenaPlayers: { w: string; b: string };
  scfens: string[];
  packed: PackedResolves;
  scsan: (string | null)[];
};

type ReplayOptions = {
  id: string;
  startedAt: string;
  endedAt: string;
  perspectiveScriptId: string;
};

function reviewScfen(snapshot: ScFenSnapshot): string {
  return formatScFen(normalizeSnapGas(snapshot));
}

export function buildThreeWayReplay(
  record: LadderGameRecord,
  steps: readonly LadderReplayStep[],
  options: ReplayOptions,
): ThreeWayReviewGame {
  assert(record.status === "finished" && record.outcome !== null, "Review export requires a finished game");
  const { id, startedAt, endedAt, perspectiveScriptId } = options;
  assert(id.trim().length > 0, "Review export requires a game ID");
  assert(perspectiveScriptId === record.a || perspectiveScriptId === record.b, "Unknown review perspective");
  const arenaPlayers = record.colourOfA === "w" ? { w: record.a, b: record.b } : { w: record.b, b: record.a };
  const playerColor = arenaPlayers.w === perspectiveScriptId ? "w" : "b";

  const [start, ...transitions] = steps;
  assert(start?.kind === "start" && start.gameId === record.recordId, "Missing start event for rated game");
  const last = steps.at(-1)!;
  const terminal = scOutcome(last.snapshot);
  assert(terminal, "Review export requires a terminal snapshot");
  assert.equal(last.snapshot.turn, record.turns, "Recorded turn count changed");
  assert.equal(last.historyTailDigest, record.integrity.historyTailDigest, "Recorded history digest changed");
  assert.equal(terminal.winner, record.outcome.winner, "Recorded winner changed");
  assert.equal(Boolean(terminal.draw), record.outcome.draw, "Recorded draw changed");
  assert.equal(transitions.length, record.windows * 2 + Number(last.kind === "opened"), "Replay window count changed");

  const scfens = [reviewScfen(start.snapshot)];
  const resolves: EndScTurnResult[] = [];
  for (const [index, step] of transitions.entries()) {
    assert(step.kind !== "start" && step.gameId === record.recordId, "Replay event belongs to another game");
    assert.equal(step.kind, index % 2 === 0 ? "opened" : "settled", "Replay event out of order");
    const resolve = step.kind === "settled" ? step.result : step.result.asResolve;
    if (step.kind === "opened") assert.equal(step.result.changed, resolve !== null, "Missing turn-open resolve");

    const snapshot = reviewScfen(step.snapshot);
    const nativeNext = resolve?.next ?? step.result.next;
    assert.equal(reviewScfen({ ...nativeNext, stored: step.snapshot.stored }), snapshot, "Native resolve diverges from captured snapshot");
    if (resolve) {
      scfens.push(snapshot);
      resolves.push(resolve);
    }
  }

  assert.equal(scfens.at(-1), reviewScfen(last.snapshot), "Replay omitted terminal snapshot");
  const packed = packResolves(scfens, resolves);
  assert(packed, "Review resolve packing failed to round trip");
  return {
    id,
    startedAt,
    endedAt,
    result: terminal.draw ? "draw" : terminal.winner === playerColor ? "win" : "loss",
    map: "eclipse",
    playerColor,
    arenaPlayers,
    scfens,
    packed,
    scsan: scsanOf(resolves),
  };
}

export function encodeThreeWayReviewExport(
  games: readonly ThreeWayReviewGame[],
  exportedAt = new Date().toISOString(),
): string {
  return `${JSON.stringify({ version: 1, exportedAt, games })}\n`;
}
