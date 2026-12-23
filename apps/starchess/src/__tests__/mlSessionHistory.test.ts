// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml
import { formatScFen, normalizeSnapGas } from "@chess-coach/starchess-core";
import { describe, expect, it } from "vitest";

import { createMatchStateFromScfen, matchReducer } from "~/app/matchReducer";
import { STAR_STARTING_SCFEN } from "~/app/seeds";
import { captureMlSessionHistory, restoreMlSessionHistory } from "~/ml/sessionHistory";

describe("live ML observation history storage", () => {
  it("round-trips settled snapshots and actions without repacking on queue updates", () => {
    const initial = createMatchStateFromScfen(STAR_STARTING_SCFEN);
    const opened = matchReducer(initial, { type: "TURN_OPEN" });
    const submitted = matchReducer(opened, { type: "SUBMIT_TURN", reason: "end" });
    const settled = matchReducer(submitted, { type: "TIMELINE_DONE" });
    const saved = captureMlSessionHistory(settled);
    expect(saved?.packed.count).toBe(1);
    const updated = { ...settled, statusText: "Plan your turn" };
    expect(captureMlSessionHistory(updated)).toBe(saved);

    const restored = restoreMlSessionHistory(JSON.parse(JSON.stringify(saved)));
    expect(restored?.settledSnapshots.map((snapshot) => formatScFen(normalizeSnapGas(snapshot))))
      .toEqual(saved?.scfens);
    expect(restored?.settledResolves).toEqual(settled.settledResolves);
    expect(restored?.reviewIndex).toBe(1);
  });

  it("keeps legacy and malformed sessions resumable without recorded history", () => {
    expect(restoreMlSessionHistory(undefined)).toBeUndefined();
    expect(restoreMlSessionHistory({ scfens: [STAR_STARTING_SCFEN, STAR_STARTING_SCFEN], packed: {
      codec: "deflate", v: 1, count: 1, data: "invalid!",
    } })).toBeUndefined();
  });
});
