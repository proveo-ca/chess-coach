// SPEC: _spec/apps/starchess/timeline/cue-projection.puml
import type { EndScTurnResult } from "@chess-coach/starchess-core";

import { projectResolvePhases } from "~/presentation/timeline/timelinePlayer";
import type { TimelineCue } from "~/types/match";
import type { ResolveWaveId } from "~/types/tutorial";

export type { ResolveWaveId } from "~/types/tutorial";

export type ResolveWave = {
  id: ResolveWaveId;
  label: string;
  cues: TimelineCue[];
};

const WAVE_ORDER: ResolveWaveId[] = [
  "specialBefore",
  "attack",
  "move",
  "specialAfter",
];

const WAVE_LABEL: Record<ResolveWaveId, string> = {
  specialBefore: "Special",
  attack: "Attack",
  move: "Move",
  specialAfter: "Special",
};

export const splitResolveWaves = (result: EndScTurnResult): ResolveWave[] => {
  const buckets = projectResolvePhases(result);
  return WAVE_ORDER.filter((id) => buckets[id].length > 0).map((id) => ({
    id,
    label: WAVE_LABEL[id],
    cues: buckets[id],
  }));
};

export const presentResolveWaveIds = (result: EndScTurnResult): ResolveWaveId[] =>
  splitResolveWaves(result).map((w) => w.id);
