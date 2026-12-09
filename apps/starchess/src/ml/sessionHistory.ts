// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml, _spec/packages/starchess-core/record-packing.puml
import {
  formatScFen,
  historyFromRecord,
  MAX_GAME_TURNS,
  normalizeSnapGas,
  packResolves,
  type EndScTurnResult,
} from "@chess-coach/starchess-core";

import type { MatchState } from "~/types/match";
import type { SavedMlSessionHistory } from "~/types/mlOpponent";

const cached = new WeakMap<readonly EndScTurnResult[], SavedMlSessionHistory | null>();

export function captureMlSessionHistory({ settledSnapshots, settledResolves }: Pick<MatchState, "settledSnapshots" | "settledResolves">): SavedMlSessionHistory | undefined {
  if (settledResolves.length === 0 || settledSnapshots.length !== settledResolves.length + 1) return;
  const previous = cached.get(settledResolves);
  if (previous !== undefined) return previous ?? undefined;
  const scfens = settledSnapshots.map((snapshot) => formatScFen(normalizeSnapGas(snapshot)));
  const packed = packResolves(scfens, settledResolves);
  const history = packed ? { scfens, packed } : null;
  cached.set(settledResolves, history);
  return history ?? undefined;
}

export function restoreMlSessionHistory(value: unknown) {
  if (typeof value !== "object" || value === null) return;
  const { scfens, packed } = value as Partial<SavedMlSessionHistory>;
  if (!Array.isArray(scfens) || scfens.length < 2 || scfens.length > MAX_GAME_TURNS * 2 + 1
    || !scfens.every((scfen) => typeof scfen === "string") || packed?.count !== scfens.length - 1
    || typeof packed.data !== "string") return;
  try {
    return { ...historyFromRecord({ scfens, packed }), reviewIndex: scfens.length - 1 };
  } catch {
    return;
  }
}
