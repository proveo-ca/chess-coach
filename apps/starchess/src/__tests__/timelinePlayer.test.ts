// SPEC: _spec/apps/starchess/timeline/cue-projection.puml, _spec/apps/starchess/timeline/cue-playback.puml
import { describe, expect, it, vi } from "vitest";

import {
  addScAction,
  addScMove,
  beginScTurn,
  endScTurn,
  parseScFen,
  placementToMap,
} from "@chess-coach/starchess-core";

import {
  playTimeline,
  projectResolveTimeline,
} from "~/presentation/timeline/timelinePlayer";
import { splitResolveWaves } from "~/presentation/timeline/resolveWaves";
import { laneFor } from "~/presentation/timeline/cueLanes";
import { SETTLE_MS } from "~/presentation/constants";

describe("cueLanes routing", () => {
  // Every emitted id shape must route to its intended lane — a future prefix
  // rename can silently steal lanes, so pin the whole table.
  const cases: Array<[string, string]> = [
    ["gd0", "gasDrop"],
    ["b0", "move"],
    ["bmc0", "collision"],
    ["ch0", "bSpecial"],
    ["chd0", "bSpecial"],
    ["chf0", "bSpecial"],
    ["chfd0", "bSpecial"],
    ["qj0", "bSpecial"],
    ["qjf0", "bSpecial"],
    ["qjfm0", "arrivalBlast"],
    ["qjfd0", "arrivalBlast"],
    ["armx0", "bSpecial"],
    ["armm0", "bSpecial"],
    ["armd0", "bSpecial"],
    ["spawn-r-e2-0", "deploy"],
    ["spawn-mine0", "deploy"],
    ["spawn-f0", "deploy"],
    ["crush0", "crush"],
    ["fcrush0", "crush"],
    ["farmx0", "mineMissile"],
    ["farmm0", "arrivalBlast"],
    ["farmd0", "arrivalBlast"],
    ["a0", "phase1Attack"],
    ["d0", "phase1Death"],
    ["dk0", "phase1Death"],
    ["m0", "phase1Death"],
    ["c0", "move"],
    ["mc0", "collision"],
    ["mm0", "mineMissile"],
    ["mt0", "mine"],
    ["prd0", "approach"],
    ["prdm0", "approach"],
    ["pro0", "approach"],
    ["f0", "move"],
    ["fmc0", "collision"],
    ["pw0", "promoWalk"],
    ["pd0", "promoDeploy"],
    ["pwb0", "promoWalk"],
    ["pdb0", "promoDeploy"],
  ];
  for (const [id, lane] of cases) {
    it(`routes ${id} → ${lane}`, () => {
      expect(laneFor(id).lane).toBe(lane);
    });
  }
});

describe("Marine rifle misses", () => {
  const resolve = (placement: string, orders: string, gas = "33", extra = "") =>
    endScTurn(parseScFen(`SCFEN|${placement}|23|33|P|G:${gas}:33|B:8:8|Q:${orders}${extra}`),
      { skipTurnStartChecks: true });

  it.each([
    ["k7/8/8/8/8/8/4P3/4K3", "w:C=e2d3;b:", "33", "w", "e2", "d3"],
    ["k7/8/8/8/8/3p4/4P3/4K3", "w:C=e2d3;b:B=stimStep:d3:d2", "32", "w", "e2", "d3"],
    ["k7/8/8/8/8/8/4P3/4K3", "w:B=stimStep:e2:e3,C=e3d4;b:", "23", "w", "e3", "d4"],
    ["k7/3p4/4P3/8/8/8/8/4K3", "w:B=stimStep:e6:e7;b:C=d7e6", "23", "b", "d7", "e6"],
    ["k7/8/8/8/8/8/8/4K3", "w:B=deploy:e1:d1:p,C=d1c2;b:", "23", "w", "d1", "c2"],
  ])("plays the ordered diagonal after gas settlement for %s %s", (placement, orders, gas, color, from, to) => {
    const result = resolve(placement, orders, gas);
    const attack = splitResolveWaves(result).find(w => w.id === "attack");
    expect(attack?.cues).toEqual([expect.objectContaining({
      kind: "attack", lane: "phase1Attack", board: "afterB", fizzle: true, piece: "p", color, from, to,
    })]);
    expect(result.resolved.attacks).toEqual([]);
    expect(result.resolved.moves).toEqual([]);
    expect(result.next.placement).toBe(result.afterB.placement);
  });

  it("omits hidden enemy orders from live timing and keeps both shots in full review", () => {
    const result = resolve("k7/3p4/8/8/8/8/4P3/4K3", "w:C=e2d3;b:C=d7e6");
    expect(projectResolveTimeline(result, "w").map(c => c.color)).toEqual(["w"]);
    expect(projectResolveTimeline(result, "b").map(c => c.color)).toEqual(["b"]);
    expect(projectResolveTimeline(result).map(c => c.color)).toEqual(["w", "b"]);
    const hidden = resolve("k7/3p4/8/8/8/8/8/4K3", "w:;b:C=d7e6");
    expect(projectResolveTimeline(hidden, "w")).toEqual([]);
  });

  it("fires with a visible enemy before handing a killed shooter to the death layer", () => {
    const result = resolve("k7/8/8/8/8/3p4/4P3/4K3", "w:C=e2f3;b:C=d3e2");
    expect(projectResolveTimeline(result, "b").slice(0, 3)).toMatchObject([
      { kind: "attack", from: "d3", to: "e2" },
      { kind: "attack", from: "e2", to: "f3", fizzle: true },
      { kind: "death", at: "e2", color: "w" },
    ]);
  });

  it.each([
    ["k7/8/8/8/8/8/4P3/4K3", "w:C=e2e3;b:", "33", ""],
    ["k7/8/8/8/8/3p4/4P3/4K3", "w:C=e2d3;b:", "33", ""],
    ["k7/8/8/8/8/3p4/4P3/4K3", "w:C=e2d3;b:F=stimStep:d3:d2", "32", ""],
    ["k7/8/8/8/8/8/4P3/4K3", "w:C=e2d3;b:", "33", "|M:w:;b:d3"],
    ["8/8/8/8/8/3k4/4P3/K7", "w:C=e2d3;b:", "33", ""],
    ["8/8/8/8/8/4k3/4P3/K7", "w:C=e2d3;b:B=deploy:e3:e2:p", "32", ""],
  ])("never adds a miss to a move, hit, cleared mine or lost order for %s %s", (placement, orders, gas, extra) => {
    const cues = projectResolveTimeline(resolve(placement, orders, gas, extra));
    expect(cues.filter(c => c.kind === "attack" && c.fizzle)).toEqual([]);
  });
});

describe("timelinePlayer", () => {
  it("promotes on c1 before the BattleShip moves back to c2", () => {
    const result = endScTurn(parseScFen(
      "SCFEN|3nk3/2pppp2/8/8/8/8/2pPPP2/4K3|4|33|P|G:10:11|Q:w:;b:B=stimStep:c2:c1:q,C=c1c2",
    ));
    const cues = projectResolveTimeline(result);
    expect(cues.map(c => c.lane)).toEqual(["gasDrop", "move", "promoWalk", "promoDeploy", "move"]);
    expect(splitResolveWaves(result).map(w => [w.id, w.cues.map(c => c.lane)])).toEqual([
      ["specialBefore", ["gasDrop", "move", "promoWalk", "promoDeploy"]],
      ["move", ["move"]],
    ]);
    const jobs: Array<() => void> = [];
    const boards: string[] = [];
    playTimeline(result, {
      delay: (_ms, run) => { jobs.push(run); return () => undefined; },
    }, {
      onStart: () => undefined,
      onCommit: ({ placement }) => {
        if (!placement) return;
        const board = placementToMap(placement);
        const pair = (board.get("c1")?.type ?? "-") + (board.get("c2")?.type ?? "-");
        if (boards.at(-1) !== pair) boards.push(pair);
      },
      onDone: () => undefined,
    });
    while (jobs.length) jobs.shift()!();
    expect(boards).toEqual(["-p", "p-", "--", "q-", "-q"]);
  });

  it("suppresses both promotion cues when Charon kills the arrival in the same phase", () => {
    const result = endScTurn(parseScFen(
      "SCFEN|k7/4P3/8/1b6/8/8/8/4K3|11|33|P|G:10:22|Q:w:B=stimStep:e7:e8:q;b:B=charonMissiles:b5:e8",
    ));
    expect(result.resolved.promotions).toHaveLength(1);
    const cues = projectResolveTimeline(result);
    expect(cues.at(-1)).toMatchObject({ kind: "death", at: "e8" });
    expect(cues.some(c => c.lane === "promoWalk" || c.kind === "deploy")).toBe(false);
  });

  it.each(["B", "F"])("keeps only the replacement when a %s drop crushes an identical promoted unit", timing => {
    const result = endScTurn(parseScFen(
      `SCFEN|k7/3KP3/8/8/8/8/8/8|11|33|P|G:02:22|B:4:4|Q:w:${timing}=stimStep:e7:e8:n,${timing}=deploy:d7:e8:n;b:`,
    ));
    expect(result.resolved.promotions).toHaveLength(1);
    const cues = projectResolveTimeline(result);
    expect(cues.filter(c => c.kind === "deploy")).toMatchObject([{ at: "e8", piece: "n", lane: "deploy" }]);
    expect(cues.filter(c => c.kind === "death")).toMatchObject([{ at: "e8", piece: "n", lane: "crush" }]);
    expect(cues.some(c => c.lane === "promoWalk")).toBe(false);
  });

  it("finishes the B promotion before the classical shot kills the promoted ship", () => {
    const result = endScTurn(parseScFen(
      "SCFEN|k6r/4P3/8/8/8/8/8/4K3|1|33|P|G:01:11|Q:w:B=stimStep:e7:e8:q;b:C=h8e8",
    ));
    const cues = projectResolveTimeline(result);
    expect(cues.slice(2, 4).map(c => c.lane)).toEqual(["promoWalk", "promoDeploy"]);
    expect(cues.findIndex(c => c.kind === "death" && c.piece === "q" && c.at === "e8")).toBeGreaterThan(3);
  });

  it("plays the classical promotion before a late deployment crushes it", () => {
    const result = endScTurn(parseScFen(
      "SCFEN|4k3/8/8/8/8/8/2pK4/8|1|33|P|G:01:11|B:4:4|Q:w:F=deploy:d2:c1:b;b:C=c2c1q",
    ), { skipTurnStartChecks: true });
    expect(projectResolveTimeline(result).map(c => c.lane)).toEqual([
      "move", "promoWalk", "promoDeploy", "gasDrop", "deploy", "crush",
    ]);
  });

  it("keeps an F-only promotion in the late special wave", () => {
    const result = endScTurn(parseScFen(
      "SCFEN|k7/4P3/8/8/8/8/8/4K3|1|33|P|G:01:11|Q:w:F=stimStep:e7:e8:q;b:",
    ));
    expect(splitResolveWaves(result).map(w => [w.id, w.cues.map(c => c.lane)])).toEqual([
      ["specialAfter", ["gasDrop", "move", "promoWalk", "promoDeploy"]],
    ]);
  });

  it("projects B-only stimStep as a move cue", () => {
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/4P3/4K3|11|33|P|G:22:22|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: { timing: "B", kind: "stimStep", color: "w", from: "e2", to: "e3" },
    }).snapshot;
    const result = endScTurn(snap);
    const cues = projectResolveTimeline(result);
    expect(cues.some((c) => c.kind === "move" && c.from === "e2" && c.to === "e3")).toBe(
      true,
    );
    const step = cues.find((c) => c.kind === "move" && c.from === "e2");
    expect(step && "stim" in step && step.stim).toBe(true);
  });

  it("migrates U: green aura with gas-step then classical move", () => {
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/4P3/4K3|11|33|P|G:22:22|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: { timing: "B", kind: "stimStep", color: "w", from: "e2", to: "e3" },
    }).snapshot;
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "w",
        from: "e2",
        to: "e3",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    expect(result.next.specialsUsed).toEqual(["e4"]);

    const jobs: { ms: number; fn: () => void }[] = [];
    const scheduler = {
      delay: (ms: number, fn: () => void) => {
        jobs.push({ ms, fn });
        return () => {};
      },
    };
    const commits: Array<{ specialsUsed?: readonly string[] }> = [];
    playTimeline(result, scheduler, {
      onStart: () => {},
      onCommit: (patch) => {
        if (patch.specialsUsed !== undefined) {
          commits.push({ specialsUsed: patch.specialsUsed });
        }
      },
      onDone: () => {},
    });
    // Drain scheduled work (gas → stim → classical).
    for (let i = 0; i < 40 && jobs.length > 0; i++) {
      const batch = jobs.splice(0, jobs.length);
      for (const j of batch) j.fn();
    }
    const usedSeq = commits.map((c) => (c.specialsUsed ?? []).join(","));
    expect(usedSeq.some((s) => s.includes("e2"))).toBe(true);
    expect(usedSeq.some((s) => s === "e3" || s.includes("e3"))).toBe(true);
    expect(usedSeq.at(-1)).toBe("e4");
  });

  it("projects promotion walk-off then deploy", () => {
    let snap = parseScFen(
      "SCFEN|k7/4P3/8/8/8/8/8/4K3|1|33|P|G:11:11|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "w",
        from: "e7",
        to: "e8",
        promotion: "q",
      },
    }).snapshot;
    const result = endScTurn(snap);
    const cues = projectResolveTimeline(result);
    expect(
      cues.some((c) => {
        if (c.kind !== "move" || !c.id.startsWith("pw") || c.from !== "e8") return false;
        return String(c.to) === "e9";
      }),
    ).toBe(true);
    expect(cues.some((c) => c.kind === "deploy" && c.piece === "q")).toBe(true);
  });

  it("promo walk-off vacates e8 after classical lands the Marine (no ghost)", () => {
    let snap = parseScFen(
      "SCFEN|k7/4P3/8/8/8/8/8/4K3|1|33|P|G:11:11|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "w",
        from: "e7",
        to: "e8",
        promotion: "q",
      },
    }).snapshot;
    const result = endScTurn(snap);

    type Job = { ms: number; fn: () => void };
    const jobs: Job[] = [];
    const scheduler = {
      delay: (ms: number, fn: () => void) => {
        jobs.push({ ms, fn });
        return () => undefined;
      },
    };
    const placements: string[] = [];
    playTimeline(result, scheduler, {
      onStart: () => undefined,
      onCommit: (patch) => {
        if (patch.placement) placements.push(patch.placement);
      },
      onDone: () => undefined,
    });
    while (jobs.length) jobs.shift()!.fn();

    // After classical land: Marine on e8 (not still on e7).
    const withMarineOnE8 = placements.some((p) => {
      const map = placementToMap(p);
      const e8 = map.get("e8");
      return e8?.type === "p" && e8.color === "w" && !map.has("e7");
    });
    expect(withMarineOnE8).toBe(true);
    // After walk-off: e8 vacated before final BattleShip.
    const vacated = placements.some((p) => !placementToMap(p).has("e8"));
    expect(vacated).toBe(true);
    expect(placementToMap(placements.at(-1)!).get("e8")).toMatchObject({
      type: "q",
      color: "w",
    });
  });

  it("keeps the marine on the square until its promo deploy plays (gas promote)", () => {
    // A gas step onto the last rank promotes inside `submit-turn`, which writes
    // the promoted unit straight into `afterB`. The board must not reveal it
    // there: the promo walk-off + deploy cues are what introduce it, so showing
    // it on the afterB rung deploys the unit, yanks it away for the walk-off,
    // then deploys it a second time.
    let snap = parseScFen(
      "SCFEN|k7/4P3/8/8/8/8/8/4K3|11|33|P|G:22:22|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "B",
        kind: "stimStep",
        color: "w",
        from: "e7",
        to: "e8",
        promotion: "q",
      },
    }).snapshot;
    const result = endScTurn(snap);

    // Core is right to promote — the unit is a BattleShip for everything after B.
    expect(result.resolved.promotions).toEqual([
      expect.objectContaining({ at: "e8", unit: "q", color: "w" }),
    ]);
    expect(placementToMap(result.afterB.placement).get("e8")).toMatchObject({
      type: "q",
    });

    type Job = { ms: number; fn: () => void };
    const jobs: Job[] = [];
    const scheduler = {
      delay: (ms: number, fn: () => void) => {
        jobs.push({ ms, fn });
        return () => undefined;
      },
    };
    const placements: string[] = [];
    playTimeline(result, scheduler, {
      onStart: () => undefined,
      onCommit: (patch) => {
        if (patch.placement) placements.push(patch.placement);
      },
      onDone: () => undefined,
    });

    while (jobs.length) jobs.shift()!.fn();

    const onE8 = placements.map((pl) => placementToMap(pl).get("e8")?.type);
    // The marine occupies e8 once the gas step lands...
    const marineAt = onE8.indexOf("p");
    expect(marineAt).toBeGreaterThanOrEqual(0);
    // ...the walk-off vacates it...
    const vacatedAt = onE8.indexOf(undefined, marineAt);
    expect(vacatedAt).toBeGreaterThan(marineAt);
    // ...and only then does the BattleShip arrive, exactly once and last.
    const battleShipAt = onE8.indexOf("q");
    expect(battleShipAt).toBeGreaterThan(vacatedAt);
    expect(onE8.slice(0, vacatedAt)).not.toContain("q");
    expect(placementToMap(placements.at(-1)!).get("e8")).toMatchObject({
      type: "q",
      color: "w",
    });
  });

  it("emits a single deploy for a B-gas promotion (no B-diff double)", () => {
    // The promoted unit is already in afterB, so the B placement diff wants to
    // deploy it — but the promotions block walks the marine off and deploys it
    // there. Both firing reads as deploy → marine back → deploy again.
    let snap = parseScFen(
      "SCFEN|k7/4P3/8/8/8/8/8/4K3|11|33|P|G:22:22|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "B",
        kind: "stimStep",
        color: "w",
        from: "e7",
        to: "e8",
        promotion: "q",
      },
    }).snapshot;
    const result = endScTurn(snap);
    const cues = projectResolveTimeline(result);
    const deploys = cues.filter((c) => c.kind === "deploy" && c.at === "e8");
    expect(deploys).toHaveLength(1);
    expect(deploys[0]).toMatchObject({ piece: "q", color: "w" });
    // Walk-off still precedes the one deploy: marine lands, walks away, unit arrives.
    const walkIdx = cues.findIndex(
      (c) => c.kind === "move" && c.id.startsWith("pw") && c.from === "e8",
    );
    const deployIdx = cues.findIndex((c) => c.kind === "deploy" && c.at === "e8");
    expect(walkIdx).toBeGreaterThanOrEqual(0);
    expect(deployIdx).toBeGreaterThan(walkIdx);
  });

  it("places the promoted unit when deploy starts (no late auto-deploy surprise)", () => {
    let snap = parseScFen(
      "SCFEN|k7/4P3/8/8/8/8/8/4K3|1|33|P|G:11:11|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "w",
        from: "e7",
        to: "e8",
        promotion: "q",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });

    type Job = { ms: number; fn: () => void };
    const jobs: Job[] = [];
    const scheduler = {
      delay: (ms: number, fn: () => void) => {
        jobs.push({ ms, fn });
        return () => undefined;
      },
    };
    type Commit = {
      placement?: string;
      playingIds?: readonly string[];
    };
    const commits: Commit[] = [];
    playTimeline(result, scheduler, {
      onStart: () => undefined,
      onCommit: (patch) => {
        commits.push({
          placement: patch.placement,
          playingIds: patch.playingIds,
        });
      },
      onDone: () => undefined,
    });

    // Drive until a promo deploy id is playing.
    while (jobs.length) {
      const playing = commits.at(-1)?.playingIds ?? [];
      if (playing.some((id) => id.startsWith("pd"))) break;
      jobs.shift()!.fn();
    }
    const duringDeploy = commits
      .filter((c) => c.playingIds?.some((id) => id.startsWith("pd")))
      .at(-1);
    expect(duringDeploy?.placement).toBeTruthy();
    expect(placementToMap(duringDeploy!.placement!).get("e8")).toMatchObject({
      type: "q",
      color: "w",
    });

    while (jobs.length) jobs.shift()!.fn();
  });

  it("projects post-move mineTrigger death after the walk-on (promotion × mine)", () => {
    let snap = parseScFen(
      "SCFEN|k7/4P3/8/8/8/8/8/4K3|1|33|P|G:11:11|M:b:e8|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "w",
        from: "e7",
        to: "e8",
        promotion: "q",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    expect(result.resolved.mineTriggers).toEqual([
      expect.objectContaining({ kind: "mineBlast", to: "e8", victim: { piece: "p", color: "w" } }),
    ]);
    expect(result.resolved.promotions).toEqual([]);

    const cues = projectResolveTimeline(result);
    const kinds = cues.map((c) => c.kind);
    expect(kinds).toEqual(["move", "death", "death"]);
    expect(cues[0]).toMatchObject({ kind: "move", from: "e7", to: "e8", piece: "p" });
    expect(cues[1]).toMatchObject({
      kind: "death",
      id: expect.stringMatching(/^mtm/),
      at: "e8",
      mine: true,
    });
    expect(cues[2]).toMatchObject({
      kind: "death",
      id: expect.stringMatching(/^mt\d/),
      piece: "p",
      color: "w",
      at: "e8",
    });

    type Job = { ms: number; fn: () => void };
    const jobs: Job[] = [];
    const scheduler = {
      delay: (ms: number, fn: () => void) => {
        jobs.push({ ms, fn });
        return () => undefined;
      },
    };
    const playingLog: string[][] = [];
    const mineLog: Array<unknown> = [];
    playTimeline(result, scheduler, {
      onStart: () => undefined,
      onCommit: (patch) => {
        if (patch.playingIds) playingLog.push([...patch.playingIds]);
        if (patch.mines !== undefined) mineLog.push(patch.mines);
      },
      onDone: () => undefined,
    });
    while (
      jobs.length &&
      !playingLog.some((ids) => ids.some((id) => id.startsWith("mt")))
    ) {
      jobs.shift()!.fn();
    }
    expect(playingLog.some((ids) => ids.some((id) => id.startsWith("mt")))).toBe(true);
    expect(mineLog.some((m) => Array.isArray(m) && m.length === 0)).toBe(true);
  });

  it("projects Command Center spawn as a deploy cue", () => {
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/8/4K3|1|33|P|G:11:11|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "B",
        kind: "deploy",
        color: "w",
        from: "e1",
        to: "e2",
        unit: "r",
      },
    }).snapshot;
    const result = endScTurn(snap);
    const cues = projectResolveTimeline(result);
    const deploy = cues.find((c) => c.kind === "deploy" && c.id.startsWith("spawn-"));
    expect(deploy).toMatchObject({
      kind: "deploy",
      piece: "r",
      color: "w",
      at: "e2",
    });
  });

  it("projects deploy and crush death cues when spawning onto an enemy unit", () => {
    // White spawns a marine on e2, crushing black Hoverbike on e2.
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/4n3/4K3|1|33|P|G:11:11|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "B",
        kind: "deploy",
        color: "w",
        from: "e1",
        to: "e2",
        unit: "p",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    const cues = projectResolveTimeline(result);
    const deploy = cues.find((c) => c.kind === "deploy" && c.at === "e2");
    expect(deploy).toMatchObject({
      kind: "deploy",
      piece: "p",
      color: "w",
      at: "e2",
    });
    const crushDeath = cues.find(
      (c) => c.kind === "death" && c.id.startsWith("crush") && c.at === "e2",
    );
    expect(crushDeath).toMatchObject({
      kind: "death",
      piece: "n",
      color: "b",
      at: "e2",
    });
  });

  it("projects deploy and crush death cues when spawning onto an ally unit", () => {
    // White spawns a marine on e2, replacing white Tank on e2.
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/4R3/4K3|1|33|P|G:11:11|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "B",
        kind: "deploy",
        color: "w",
        from: "e1",
        to: "e2",
        unit: "p",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    const cues = projectResolveTimeline(result);
    expect(cues.find((c) => c.kind === "deploy" && c.at === "e2")).toMatchObject({
      kind: "deploy",
      piece: "p",
      color: "w",
      at: "e2",
    });
    expect(
      cues.find((c) => c.kind === "death" && c.id.startsWith("crush") && c.at === "e2"),
    ).toMatchObject({
      kind: "death",
      piece: "r",
      color: "w",
      at: "e2",
    });
  });

  it("projects deploy and death cues for same-type ally replace (diff-identical)", () => {
    // White Marine on e2 replaced by deployed white Marine — placement unchanged,
    // so the diff emits nothing; cues must come from the crush event.
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/4P3/4K3|1|33|P|G:11:11|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "B",
        kind: "deploy",
        color: "w",
        from: "e1",
        to: "e2",
        unit: "p",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    expect(
      result.events.find((ev) => ev.kind === "deploy"),
    ).toMatchObject({ victim: { type: "p", color: "w" } });
    const cues = projectResolveTimeline(result);
    expect(cues.find((c) => c.kind === "deploy" && c.at === "e2")).toMatchObject({
      kind: "deploy",
      piece: "p",
      color: "w",
      at: "e2",
    });
    expect(
      cues.find((c) => c.kind === "death" && c.id.startsWith("crush") && c.at === "e2"),
    ).toMatchObject({ piece: "p", color: "w", at: "e2" });
  });

  it("plays deploy and crush death cues even when the spawned unit dies later the same turn", () => {
    // White spawns marine on e2 (crushing black Hoverbike e2 in B).
    // A black spider mine on e2 detonates, killing the spawned marine.
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/4n3/4K3|1|33|P|G:11:11|Q:w:;b:",
    );
    snap = {
      ...snap,
      mines: [{ at: "e2", color: "b" }],
    };
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "B",
        kind: "deploy",
        color: "w",
        from: "e1",
        to: "e2",
        unit: "p",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    const cues = projectResolveTimeline(result);
    // Deploy and crush death cues must be present despite white marine dying on e2.
    expect(cues.some((c) => c.kind === "deploy" && c.at === "e2")).toBe(true);
    expect(
      cues.some((c) => c.kind === "death" && c.id.startsWith("crush") && c.at === "e2"),
    ).toBe(true);
  });

  it("plays boom + hull when a gas step lands on a hostile mine", () => {
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/4P3/4K3|21|33|P|G:33:33|Q:w:;b:|M:w:;b:e3",
    );
    snap = addScAction({
      snapshot: snap,
      action: { timing: "B", kind: "stimStep", color: "w", from: "e2", to: "e3" },
    }).snapshot;
    const cues = projectResolveTimeline(endScTurn(snap, { skipTurnStartChecks: true }));
    // The marine still hops, then the mine goes off under it.
    const step = cues.findIndex((c) => c.kind === "move" && c.to === "e3");
    const boom = cues.findIndex(
      (c) => c.kind === "death" && c.id.startsWith("armm") && c.at === "e3",
    );
    const hull = cues.findIndex(
      (c) => c.kind === "death" && c.id.startsWith("armd") && c.piece === "p",
    );
    expect(step).toBeGreaterThanOrEqual(0);
    expect(boom).toBeGreaterThan(step);
    expect(hull).toBeGreaterThan(boom);
  });

  it("plays deploy + boom when a drop lands on a hostile mine", () => {
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/8/4K3|21|33|P|G:33:33|Q:w:;b:|M:w:;b:d2",
    );
    snap = addScAction({
      snapshot: snap,
      action: { timing: "B", kind: "deploy", color: "w", from: "e1", to: "d2", unit: "p" },
    }).snapshot;
    const cues = projectResolveTimeline(endScTurn(snap, { skipTurnStartChecks: true }));
    const deploy = cues.findIndex((c) => c.kind === "deploy" && c.at === "d2");
    const boom = cues.findIndex(
      (c) => c.kind === "death" && c.id.startsWith("armm") && c.at === "d2",
    );
    expect(deploy).toBeGreaterThanOrEqual(0);
    expect(boom).toBeGreaterThan(deploy);
    expect(
      cues.some((c) => c.kind === "death" && c.id.startsWith("armd") && c.at === "d2"),
    ).toBe(true);
  });

  it("plays chase missile + boom when a fog approach crosses a mine", () => {
    // Tank a1→a8 discovers the marine on a6, shoots, then the mine on a3
    // chases it onto the landing tile.
    let snap = parseScFen(
      "SCFEN|4k3/8/p7/8/8/8/8/R3K3|0|33|P|G:11:11|Q:w:;b:|M:w:;b:a3",
    );
    snap = addScAction({
      snapshot: snap,
      action: { timing: "C", kind: "classical", color: "w", from: "a1", to: "a8" },
    }).snapshot;
    const cues = projectResolveTimeline(endScTurn(snap, { skipTurnStartChecks: true }));
    const shot = cues.findIndex((c) => c.kind === "attack" && c.id.startsWith("pra"));
    const missile = cues.findIndex(
      (c) => c.kind === "mineMissile" && c.from === "a3" && c.to === "a6",
    );
    const boom = cues.findIndex((c) => c.id.startsWith("prm") && c.kind === "death");
    const hull = cues.findIndex(
      (c) => c.kind === "death" && c.id.startsWith("prv") && c.piece === "r",
    );
    expect(shot).toBeGreaterThanOrEqual(0);
    expect(missile).toBeGreaterThan(shot);
    expect(boom).toBeGreaterThan(missile);
    expect(hull).toBeGreaterThan(boom);
  });

  it("plays spawn deploy even when the unit dies later the same turn", () => {
    // White spawns a Marine on e2; black Tank on e8 finds it mid-ray (path-reveal).
    let snap = parseScFen(
      "SCFEN|4rk2/8/8/8/8/8/8/4K3|1|33|P|G:11:11|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "B",
        kind: "deploy",
        color: "w",
        from: "e1",
        to: "e2",
        unit: "p",
      },
    }).snapshot;
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "b",
        from: "e8",
        to: "e2",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    expect(placementToMap(result.afterB.placement).get("e2")).toMatchObject({
      type: "p",
      color: "w",
    });
    expect(placementToMap(result.next.placement).get("e2")).toMatchObject({
      type: "r",
      color: "b",
    });
    const cues = projectResolveTimeline(result);
    // The drop always plays; the killing shot lands after it.
    const deploy = cues.findIndex((c) => c.kind === "deploy" && c.at === "e2");
    const death = cues.findIndex((c) => c.kind === "death" && c.at === "e2");
    expect(deploy).toBeGreaterThanOrEqual(0);
    expect(death).toBeGreaterThan(deploy);
  });

  it("keeps the deploy cue when the spawned unit captures and occupies", () => {
    // White spawns a Marine on e2, then C captures the Hoverbike on d3.
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/3n4/8/4K3|1|33|P|G:11:11|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "B",
        kind: "deploy",
        color: "w",
        from: "e1",
        to: "e2",
        unit: "p",
      },
    }).snapshot;
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "w",
        from: "e2",
        to: "d3",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    expect(placementToMap(result.next.placement).get("d3")).toMatchObject({
      type: "p",
      color: "w",
    });
    const cues = projectResolveTimeline(result);
    const deploy = cues.findIndex((c) => c.kind === "deploy" && c.at === "e2");
    const attack = cues.findIndex((c) => c.kind === "attack" && c.to === "d3");
    expect(deploy).toBeGreaterThanOrEqual(0);
    expect(attack).toBeGreaterThan(deploy);
  });

  it("keeps the deploy cue when the spawned unit moves away", () => {
    // White spawns a Marine on e2, then C walks it to e3.
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/8/4K3|1|33|P|G:11:11|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "B",
        kind: "deploy",
        color: "w",
        from: "e1",
        to: "e2",
        unit: "p",
      },
    }).snapshot;
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "w",
        from: "e2",
        to: "e3",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    const cues = projectResolveTimeline(result);
    const deploy = cues.findIndex((c) => c.kind === "deploy" && c.at === "e2");
    const move = cues.findIndex(
      (c) => c.kind === "move" && !c.stim && c.from === "e2" && c.to === "e3",
    );
    expect(deploy).toBeGreaterThanOrEqual(0);
    expect(move).toBeGreaterThan(deploy);
  });

  it("projects an F-rank spawn deploy after attacks and moves", () => {
    // White moves first (C), then drops a Marine (F) — the deploy plays last.
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/P7/4K3|1|33|P|G:11:11|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "w",
        from: "a2",
        to: "a3",
      },
    }).snapshot;
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "F",
        kind: "deploy",
        color: "w",
        from: "e1",
        to: "e2",
        unit: "p",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    const cues = projectResolveTimeline(result);
    const deploy = cues.find((c) => c.kind === "deploy" && c.at === "e2");
    expect(deploy).toBeDefined();
    expect(deploy!.id.startsWith("spawn-f")).toBe(true);
    expect(deploy!.lane).toBe("deploy");
    expect(deploy!.board).toBe("afterMove");
    const move = cues.findIndex(
      (c) => c.kind === "move" && !c.stim && c.to === "a3",
    );
    const deployIdx = cues.findIndex((c) => c.id === deploy!.id);
    expect(deployIdx).toBeGreaterThan(move);
  });

  it("plays F-rank deploy + boom when the late drop lands on a hostile mine", () => {
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/8/4K3|21|33|P|G:33:33|Q:w:;b:|M:w:;b:e2",
    );
    snap = addScAction({
      snapshot: snap,
      action: { timing: "F", kind: "deploy", color: "w", from: "e1", to: "e2", unit: "p" },
    }).snapshot;
    const cues = projectResolveTimeline(endScTurn(snap, { skipTurnStartChecks: true }));
    const deploy = cues.findIndex(
      (c) => c.kind === "deploy" && c.id.startsWith("spawn-f"),
    );
    const boom = cues.findIndex(
      (c) => c.kind === "death" && c.id.startsWith("farmm") && c.at === "e2",
    );
    const hull = cues.findIndex(
      (c) => c.kind === "death" && c.id.startsWith("farmd") && c.at === "e2",
    );
    expect(deploy).toBeGreaterThanOrEqual(0);
    expect(boom).toBeGreaterThan(deploy);
    expect(hull).toBeGreaterThan(boom);
  });

  it("an F-rank deploy window never rewinds placement committed by earlier waves", () => {
    // C moves a2→a3, F deploys on e2. While the deploy window plays, the
    // moved Marine must stay on a3 (applyAfterB rewind would resurrect it on a2).
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/P7/4K3|1|33|P|G:11:11|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "w",
        from: "a2",
        to: "a3",
      },
    }).snapshot;
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "F",
        kind: "deploy",
        color: "w",
        from: "e1",
        to: "e2",
        unit: "p",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    const jobs: { ms: number; fn: () => void }[] = [];
    const scheduler = {
      delay: (ms: number, fn: () => void) => {
        jobs.push({ ms, fn });
        return () => {};
      },
    };
    type Patch = { placement?: string; playingIds?: readonly string[] };
    const patches: Patch[] = [];
    playTimeline(result, scheduler, {
      onStart: () => {},
      onCommit: (patch) => patches.push(patch),
      onDone: () => {},
    });
    for (let i = 0; i < 80 && jobs.length > 0; i++) {
      const batch = jobs.splice(0, jobs.length);
      for (const j of batch) j.fn();
    }
    const deployStart = patches.findIndex((p) =>
      (p.playingIds ?? []).some((id) => id.startsWith("spawn-f")),
    );
    expect(deployStart).toBeGreaterThanOrEqual(0);
    const board = placementToMap(patches[deployStart]!.placement!);
    // The classical relocate survives into the deploy window…
    expect(board.get("a3")).toMatchObject({ type: "p", color: "w" });
    expect(board.has("a2")).toBe(false);
    // …and the deployed hull is placed forward, not by an afterB rewind.
    expect(board.get("e2")).toMatchObject({ type: "p", color: "w" });
    expect(patches.at(-1)!.placement).toBe(result.next.placement);
  });

  it("plays an F-rank deploy and its crush death after attacks and moves", () => {
    // White moves a2→a3 (C), then late-drops a Marine onto the Hoverbike on e2 (F).
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/P3n3/4K3|1|33|P|G:11:11|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "w",
        from: "a2",
        to: "a3",
      },
    }).snapshot;
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "F",
        kind: "deploy",
        color: "w",
        from: "e1",
        to: "e2",
        unit: "p",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    const cues = projectResolveTimeline(result);
    const move = cues.findIndex(
      (c) => c.kind === "move" && !c.stim && c.to === "a3",
    );
    const deploy = cues.findIndex(
      (c) => c.kind === "deploy" && c.id.startsWith("spawn-f"),
    );
    const crush = cues.findIndex(
      (c) => c.kind === "death" && c.id.startsWith("fcrush") && c.at === "e2",
    );
    expect(move).toBeGreaterThanOrEqual(0);
    expect(deploy).toBeGreaterThan(move);
    expect(crush).toBe(deploy + 1);
    // Wave bucketing: deploy AND crush land in specialAfter together.
    const waves = splitResolveWaves(result);
    const afterWave = waves.find((w) => w.id === "specialAfter")!;
    expect(afterWave.cues.some((c) => c.kind === "deploy")).toBe(true);
    expect(afterWave.cues.some((c) => c.id.startsWith("fcrush"))).toBe(true);
  });

  it("projects an F-rank stimStep mine blast with farmm/farmd ids", () => {
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/4P3/4K3|21|33|P|G:33:33|Q:w:;b:|M:w:;b:e3",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "F",
        kind: "stimStep",
        color: "w",
        from: "e2",
        to: "e3",
      },
    }).snapshot;
    const cues = projectResolveTimeline(endScTurn(snap, { skipTurnStartChecks: true }));
    const boom = cues.findIndex(
      (c) => c.kind === "death" && c.id.startsWith("farmm") && c.at === "e3",
    );
    const hull = cues.findIndex(
      (c) => c.kind === "death" && c.id.startsWith("farmd") && c.piece === "p",
    );
    expect(boom).toBeGreaterThanOrEqual(0);
    expect(hull).toBe(boom + 1);
  });

  it("playTimeline advances with injected scheduler", () => {
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/4P3/4K3|11|33|P|G:22:22|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: { timing: "B", kind: "stimStep", color: "w", from: "e2", to: "e3" },
    }).snapshot;
    const result = endScTurn(snap);
    const queue: Array<() => void> = [];
    const scheduler = {
      delay: (_ms: number, fn: () => void) => {
        queue.push(fn);
        return () => undefined;
      },
    };
    const onDone = vi.fn();
    playTimeline(result, scheduler, {
      onStart: () => undefined,
      onCommit: () => undefined,
      onDone,
    });
    while (queue.length) queue.shift()!();
    expect(onDone).toHaveBeenCalled();
  });

  it("defers ccShot HP until frag impact", () => {
    const snap = parseScFen(
      "SCFEN|8/8/8/2N5/4k3/8/7B/7K|0|33|P|G:11:11|Q:w:;b:",
    );
    const begun = beginScTurn(snap);
    expect(begun.changed).toBe(true);
    expect(begun.asResolve).toBeTruthy();
    const result = begun.asResolve!;

    // Standing check: attack only — never a move cue before the shot.
    const cues = projectResolveTimeline(result);
    expect(cues.every((c) => c.kind === "attack")).toBe(true);
    expect(cues[0]).toMatchObject({
      kind: "attack",
      from: "c5",
      to: "e4",
      ccShot: { target: "b" },
    });

    type Job = { ms: number; fn: () => void };
    const jobs: Job[] = [];
    const scheduler = {
      delay: (ms: number, fn: () => void) => {
        jobs.push({ ms, fn });
        return () => undefined;
      },
    };
    const livesLog: Array<{ w: number; b: number }> = [];
    playTimeline(result, scheduler, {
      onStart: () => undefined,
      onCommit: (patch) => {
        if (patch.ccLives) livesLog.push({ ...patch.ccLives });
      },
      onDone: () => undefined,
    });

    // Start commit: black still at 3 until frag.
    expect(livesLog[0]).toEqual({ w: 3, b: 3 });

    // Flush frag job (250) before attack end (1000).
    const frag = jobs.find((j) => j.ms === 250);
    expect(frag).toBeTruthy();
    frag!.fn();
    expect(livesLog.some((l) => l.b === 2)).toBe(true);
  });

  it("projects phase-1 attacks before deaths (not interleaved)", () => {
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/3p4/3RK3|0|33|P|G:11:11|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "w",
        from: "d1",
        to: "d2",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    expect(result.resolved.attacks.some((a) => a.kind === "capture")).toBe(true);
    const cues = projectResolveTimeline(result);
    const kinds = cues.map((c) => c.kind);
    const firstDeath = kinds.indexOf("death");
    const lastAttack = kinds.lastIndexOf("attack");
    expect(firstDeath).toBeGreaterThan(-1);
    expect(lastAttack).toBeGreaterThan(-1);
    expect(lastAttack).toBeLessThan(firstDeath);
  });

  it("starts phase-1 deaths at max batch impactMsFor while attacks still play", () => {
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/3p4/3RK3|0|33|P|G:11:11|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "w",
        from: "d1",
        to: "d2",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    expect(result.resolved.attacks.some((a) => a.kind === "capture")).toBe(true);

    type Job = { ms: number; fn: () => void };
    const jobs: Job[] = [];
    const scheduler = {
      delay: (ms: number, fn: () => void) => {
        jobs.push({ ms, fn });
        return () => undefined;
      },
    };
    const playingLogs: string[][] = [];
    playTimeline(result, scheduler, {
      onStart: () => undefined,
      onCommit: (patch) => {
        if (patch.playingIds && patch.playingIds.length > 0) {
          playingLogs.push([...patch.playingIds]);
        }
      },
      onDone: () => undefined,
    });

    // Attack-only window first (applyAfterB may commit empty playingIds).
    expect(playingLogs[0]?.some((id) => id.startsWith("a"))).toBe(true);
    expect(playingLogs[0]?.some((id) => id.startsWith("d"))).toBe(false);

    // Tank HE impact ≈ 22% of ATTACK_MS (220ms) — death joins while attack plays.
    const atImpact = jobs.filter((j) => j.ms === 220);
    expect(atImpact.length).toBeGreaterThan(0);
    for (const j of atImpact) j.fn();

    const overlapped = playingLogs.find(
      (ids) =>
        ids.some((id) => id.startsWith("a")) &&
        ids.some((id) => id.startsWith("d")),
    );
    expect(overlapped).toBeTruthy();

    while (jobs.length) jobs.shift()!.fn();
  });

  it("keeps attacks in playingIds until ATTACK_MS when deaths exist", () => {
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/3p4/3RK3|0|33|P|G:11:11|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "w",
        from: "d1",
        to: "d2",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    expect(result.resolved.attacks.some((a) => a.kind === "capture")).toBe(true);

    type Job = { ms: number; fn: () => void };
    const jobs: Job[] = [];
    const scheduler = {
      delay: (ms: number, fn: () => void) => {
        jobs.push({ ms, fn });
        return () => undefined;
      },
    };
    let playing: readonly string[] = [];
    playTimeline(result, scheduler, {
      onStart: () => undefined,
      onCommit: (patch) => {
        if (patch.playingIds !== undefined) playing = patch.playingIds;
      },
      onDone: () => undefined,
    });

    // Tank HE: impact 220, deathDone 720, phaseDone ATTACK_MS 1000.
    jobs.sort((a, b) => a.ms - b.ms);
    let sawAttacksAfterDeath = false;
    for (const j of jobs) {
      j.fn();
      if (j.ms === 720) {
        expect(playing.some((id) => id.startsWith("a"))).toBe(true);
        expect(playing.some((id) => id.startsWith("d"))).toBe(false);
        sawAttacksAfterDeath = true;
      }
      if (j.ms === 1000) {
        expect(playing.some((id) => id.startsWith("a"))).toBe(false);
      }
    }
    expect(sawAttacksAfterDeath).toBe(true);
  });

  it("sets attackDying at impact when death.at matches attack.from", () => {
    // Mutual diagonal Marine fire — each attacker dies on their own square.
    let snap = parseScFen(
      "SCFEN|4k3/8/8/3p4/4P3/8/8/4K3|0|33|P|G:11:11|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "w",
        from: "e4",
        to: "d5",
      },
    }).snapshot;
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "b",
        from: "d5",
        to: "e4",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    expect(result.resolved.attacks.length).toBe(2);

    type Job = { ms: number; fn: () => void };
    const jobs: Job[] = [];
    const scheduler = {
      delay: (ms: number, fn: () => void) => {
        jobs.push({ ms, fn });
        return () => undefined;
      },
    };
    let attackDying: Record<string, boolean> = {};
    let playing: readonly string[] = [];
    playTimeline(result, scheduler, {
      onStart: () => undefined,
      onCommit: (patch) => {
        if (patch.playingIds !== undefined) playing = patch.playingIds;
        if (patch.attackDying !== undefined) attackDying = patch.attackDying;
      },
      onDone: () => undefined,
    });

    const cues = projectResolveTimeline(result);
    const attacks = cues.filter((c) => c.kind === "attack");
    expect(attacks.length).toBe(2);

    // Marine rifle impact = 250ms.
    const atImpact = jobs.filter((j) => j.ms === 250);
    expect(atImpact.length).toBeGreaterThan(0);
    for (const j of atImpact) j.fn();

    for (const a of attacks) {
      expect(attackDying[a.id]).toBe(true);
    }
    expect(
      playing.some((id) => id.startsWith("a")) &&
        playing.some((id) => id.startsWith("d")),
    ).toBe(true);

    jobs.sort((a, b) => a.ms - b.ms);
    for (const j of jobs) {
      if (j.ms === 250) continue;
      j.fn();
    }
    expect(Object.keys(attackDying).length).toBe(0);
  });

  it("never dual-lists moveCollision in phase-1 attacks; projects mc deaths after moves", () => {
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/3p4/8/8/3RK3|0|33|P|G:11:11|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "w",
        from: "d1",
        to: "d5",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    expect(
      result.resolved.attacks.every(
        (a) => !("moveCollision" in a && a.moveCollision),
      ),
    ).toBe(true);

    const cues = projectResolveTimeline(result);
    if (result.resolved.moveCollisions.length > 0) {
      const firstMove = cues.findIndex(
        (c) => c.kind === "move" && c.id.startsWith("c"),
      );
      const firstMc = cues.findIndex(
        (c) => c.kind === "death" && c.id.startsWith("mc"),
      );
      expect(firstMc).toBeGreaterThan(-1);
      expect(firstMc).toBeGreaterThan(firstMove);
    }
  });

  it("plays opposing classical moves in one simultaneous window", () => {
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/4P3/4K3|0|33|P|G:11:11|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "w",
        from: "e2",
        to: "e4",
      },
    }).snapshot;
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "b",
        from: "e8",
        to: "e7",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    expect(result.resolved.moves.length).toBe(2);

    type Job = { ms: number; fn: () => void };
    const jobs: Job[] = [];
    const scheduler = {
      delay: (ms: number, fn: () => void) => {
        jobs.push({ ms, fn });
        return () => undefined;
      },
    };
    const playingLogs: string[][] = [];
    playTimeline(result, scheduler, {
      onStart: () => undefined,
      onCommit: (patch) => {
        if (patch.playingIds && patch.playingIds.length > 0) {
          playingLogs.push([...patch.playingIds]);
        }
      },
      onDone: () => undefined,
    });

    const moveWave = playingLogs.find(
      (ids) => ids.length >= 2 && ids.every((id) => id.startsWith("c")),
    );
    expect(moveWave).toBeTruthy();
    expect(moveWave!.length).toBe(2);

    while (jobs.length) jobs.shift()!.fn();
  });

  it("flips Hoverbike moveLeg to short-leg facing at the L elbow", () => {
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/8/1N2K3|0|33|P|G:11:11|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "w",
        from: "b1",
        to: "c3",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    expect(result.resolved.moves.some((m) => m.piece === "n")).toBe(true);

    type Job = { ms: number; fn: () => void };
    const jobs: Job[] = [];
    const scheduler = {
      delay: (ms: number, fn: () => void) => {
        jobs.push({ ms, fn });
        return () => undefined;
      },
    };
    const legLog: Array<Record<string, 0 | 1>> = [];
    playTimeline(result, scheduler, {
      onStart: () => undefined,
      onCommit: (patch) => {
        if (patch.moveLeg && Object.keys(patch.moveLeg).length > 0) {
          legLog.push({ ...patch.moveLeg });
        }
      },
      onDone: () => undefined,
    });

    expect(legLog.length).toBeGreaterThan(0);
    const first = legLog[0]!;
    const hoverbikeId = Object.keys(first)[0]!;
    expect(first[hoverbikeId]).toBe(0);

    // Flush until elbow (long leg = 2 × hoverbikeSquareMs = 200).
    const elbow = jobs.find((j) => j.ms === 200);
    expect(elbow).toBeTruthy();
    elbow!.fn();
    expect(legLog.some((l) => l[hoverbikeId] === 1)).toBe(true);

    while (jobs.length) jobs.shift()!.fn();
  });

  it("holds a Hoverbike move one settle window past touchdown for the idle unwind", () => {
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/8/1N2K3|0|33|P|G:11:11|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "w",
        from: "b1",
        to: "c3",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });

    type Job = { ms: number; fn: () => void };
    const jobs: Job[] = [];
    const scheduler = {
      delay: (ms: number, fn: () => void) => {
        jobs.push({ ms, fn });
        return () => undefined;
      },
    };
    const moves = new Set<string>();
    playTimeline(result, scheduler, {
      onStart: () => undefined,
      onCommit: (patch) => {
        if (patch.playingIds) for (const id of patch.playingIds) moves.add(id);
      },
      onDone: () => undefined,
    });

    // Hoverbike travel = 3 squares × 100 = 300; settle hold extends the wave to 560.
    const moveId = [...moves].find((id) => id.startsWith("c"));
    expect(moveId).toBeTruthy();
    // The elbow beat stays at 200 (facing flip), the wave end lands on 560.
    expect(jobs.some((j) => j.ms === 200)).toBe(true);
    expect(jobs.some((j) => j.ms === 300 + SETTLE_MS)).toBe(true);

    while (jobs.length) jobs.shift()!.fn();
  });

  it("projects Charon attack+death and Tactical Jump cues from B specials", () => {
    let snap = parseScFen(
      "SCFEN|k6q/8/4P3/4p3/3B4/8/8/K7|11|33|P|G:22:22|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "B",
        kind: "charonMissiles",
        color: "w",
        from: "d4",
        to: "h8",
      },
    }).snapshot;
    const charon = endScTurn(snap, { skipTurnStartChecks: true });
    const charonCues = projectResolveTimeline(charon);
    expect(charonCues.some((c) => c.kind === "attack" && c.anim === "mechaCharon")).toBe(
      true,
    );
    expect(charonCues.some((c) => c.kind === "death" && c.at === "h8")).toBe(true);

    let jumpSnap = parseScFen(
      "SCFEN|7k/8/8/8/8/8/8/Q6K|21|33|P|G:33:33|Q:w:;b:",
    );
    jumpSnap = addScAction({
      snapshot: jumpSnap,
      action: {
        timing: "B",
        kind: "tacticalJump",
        color: "w",
        from: "a1",
        to: "a3",
      },
    }).snapshot;
    const jump = endScTurn(jumpSnap, { skipTurnStartChecks: true });
    const jumpCues = projectResolveTimeline(jump);
    expect(jumpCues.some((c) => c.kind === "move" && c.shipJump && c.to === "a3")).toBe(
      true,
    );
  });

  it("projects F-rank Tactical Jump travel from the post-move square into specialAfter", () => {
    let snap = parseScFen("SCFEN|7k/8/8/8/8/8/8/Q6K|21|33|P|G:33:33|Q:w:;b:");
    snap = addScMove(snap, { color: "w", from: "a1", to: "a2" });
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "F",
        kind: "tacticalJump",
        color: "w",
        from: "a1",
        to: "a5",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    expect(result.next.placement).toBe("7k/8/8/Q7/8/8/8/7K");
    const cues = projectResolveTimeline(result);
    const travel = cues.find(
      (c) => c.kind === "move" && c.shipJump && c.id.startsWith("qjf"),
    );
    expect(travel).toMatchObject({ from: "a2", to: "a5" });
    expect(laneFor(travel!.id).board).toBe("afterMove");
    const waves = splitResolveWaves(result);
    const afterWave = waves.find((w) => w.id === "specialAfter")!;
    expect(afterWave.cues.map((c) => c.id)).toContain(travel!.id);
    expect(result.next.specialsUsed).toContain("a5");
    expect(result.next.specialsUsed).not.toContain("a2");
  });

  it("projects F-rank Charon volley and kill into specialAfter", () => {
    let snap = parseScFen("SCFEN|k6q/8/8/8/3B4/8/8/4K3|21|33|P|G:33:33|Q:w:;b:");
    snap = addScMove(snap, { color: "w", from: "d4", to: "e5" });
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "F",
        kind: "charonMissiles",
        color: "w",
        from: "d4",
        to: "h8",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    const waves = splitResolveWaves(result);
    const afterWave = waves.find((w) => w.id === "specialAfter")!;
    const ids = afterWave.cues.map((c) => c.id);
    expect(ids.some((id) => id.startsWith("chf"))).toBe(true);
    expect(ids.some((id) => id.startsWith("chfd"))).toBe(true);
    const beforeWave = waves.find((w) => w.id === "specialBefore");
    expect(
      beforeWave?.cues.some((c) => c.id.startsWith("chf")) ?? false,
    ).toBe(false);
  });

  it("projects F-rank Tactical Jump arrival blast on a mined landing", () => {
    let snap = parseScFen(
      "SCFEN|7k/8/8/8/8/8/8/Q6K|21|33|P|G:33:33|Q:w:;b:|M:w:;b:a5",
    );
    snap = addScMove(snap, { color: "w", from: "a1", to: "a2" });
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "F",
        kind: "tacticalJump",
        color: "w",
        from: "a1",
        to: "a5",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    const cues = projectResolveTimeline(result);
    const ids = cues.map((c) => c.id);
    expect(ids.filter((id) => id.startsWith("qjf"))).toHaveLength(3);
    expect(
      cues.some((c) => c.kind === "death" && c.mine && c.at === "a5"),
    ).toBe(true);
  });

  it("keeps Tactical Jump trails for 1000ms without blocking onDone", () => {
    let jumpSnap = parseScFen(
      "SCFEN|7k/8/8/8/8/8/8/Q6K|21|33|P|G:33:33|Q:w:;b:",
    );
    jumpSnap = addScAction({
      snapshot: jumpSnap,
      action: {
        timing: "B",
        kind: "tacticalJump",
        color: "w",
        from: "a1",
        to: "a3",
      },
    }).snapshot;
    const result = endScTurn(jumpSnap, { skipTurnStartChecks: true });

    type Job = { ms: number; fn: () => void };
    const jobs: Job[] = [];
    const scheduler = {
      delay: (ms: number, fn: () => void) => {
        jobs.push({ ms, fn });
        return () => undefined;
      },
    };
    let trails = 0;
    let playing = 0;
    const onDone = vi.fn();
    playTimeline(result, scheduler, {
      onStart: () => undefined,
      onCommit: (patch) => {
        if (patch.jumpTrails !== undefined) trails = patch.jumpTrails.length;
        if (patch.playingIds !== undefined) playing = patch.playingIds.length;
      },
      onDone,
    });

    const flushMs = (ms: number) => {
      const due = jobs.filter((j) => j.ms === ms);
      for (const j of due) {
        const idx = jobs.indexOf(j);
        if (idx >= 0) jobs.splice(idx, 1);
        j.fn();
      }
    };

    flushMs(260); // gas absorb → jump starts
    expect(trails).toBeGreaterThan(0);
    expect(playing).toBeGreaterThan(0);

    flushMs(200); // land
    flushMs(250); // hull + appear done → resolve may finish; trails linger
    expect(playing).toBe(0);
    expect(trails).toBeGreaterThan(0);
    expect(onDone).toHaveBeenCalled();

    flushMs(1000); // CSS trail fade mount teardown
    expect(trails).toBe(0);
  });

  it("projects a gasDrop cue before B steps (top-edge corner)", () => {
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/4P3/4K3|11|33|P|G:22:22|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: { timing: "B", kind: "stimStep", color: "w", from: "e2", to: "e3" },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    const cues = projectResolveTimeline(result);
    const drop = cues.find((c) => c.kind === "gasDrop");
    expect(drop).toMatchObject({
      kind: "gasDrop",
      at: "e2",
      color: "w",
    });
    expect(drop && "corner" in drop && ["left", "mid", "right"].includes(drop.corner)).toBe(
      true,
    );
    const dropIdx = cues.findIndex((c) => c.kind === "gasDrop");
    const stepIdx = cues.findIndex((c) => c.kind === "move" && c.from === "e2");
    expect(dropIdx).toBeGreaterThanOrEqual(0);
    expect(stepIdx).toBeGreaterThan(dropIdx);
  });

  it("vacates path-reveal victims so they do not reappear after death", () => {
    let snap = parseScFen(
      "SCFEN|7k/3p4/8/8/3R4/8/8/K7|0|33|P|G:11:11|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "w",
        from: "d4",
        to: "d8",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    expect(result.resolved.pathRevealAttacks.length).toBeGreaterThan(0);

    type Job = { ms: number; fn: () => void };
    const jobs: Job[] = [];
    const scheduler = {
      delay: (ms: number, fn: () => void) => {
        jobs.push({ ms, fn });
        return () => undefined;
      },
    };
    const placements: string[] = [];
    playTimeline(result, scheduler, {
      onStart: () => undefined,
      onCommit: (patch) => {
        if (patch.placement) placements.push(patch.placement);
      },
      onDone: () => undefined,
    });

    while (jobs.length) jobs.shift()!.fn();

    // Final board has no black Marine; a mid commit must have vacated it.
    expect(result.next.placement.includes("p")).toBe(false);
    expect(placements.some((p) => !p.includes("p"))).toBe(true);
  });

  it("projects fog path-reveal ccShot as approach → shot → stop (not post-move chip)", () => {
    // Ba1→h8; black Command Center on e5 starts outside Mecha+Command Center vision, lights mid-ray.
    let snap = parseScFen(
      "SCFEN|8/8/8/4k3/8/8/8/B6K|0|33|P|G:11:11|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "w",
        from: "a1",
        to: "h8",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    expect(result.resolved.pathRevealAttacks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "ccShot",
          piece: "b",
          pathRevealFrom: "a1",
          to: "e5",
        }),
      ]),
    );
    expect(result.next.ccLives.b).toBe(2);

    const cues = projectResolveTimeline(result);
    const pathIds = cues.filter((c) => c.id.startsWith("pr")).map((c) => c.kind);
    expect(pathIds).toEqual(["move", "attack", "move"]);

    const approach = cues.find((c) => c.id.startsWith("prd"));
    expect(approach).toMatchObject({
      kind: "move",
      from: "a1",
      piece: "b",
    });
    const shot = cues.find((c) => c.id.startsWith("pra"));
    expect(shot).toMatchObject({
      kind: "attack",
      to: "e5",
      ccShot: { target: "b", livesAfter: 2 },
    });
    const stop = cues.find((c) => c.id.startsWith("prs"));
    expect(stop).toMatchObject({ kind: "move", piece: "b" });

    type Job = { ms: number; fn: () => void };
    const jobs: Job[] = [];
    const scheduler = {
      delay: (ms: number, fn: () => void) => {
        jobs.push({ ms, fn });
        return () => undefined;
      },
    };
    const livesLog: Array<{ w: number; b: number }> = [];
    playTimeline(result, scheduler, {
      onStart: () => undefined,
      onCommit: (patch) => {
        if (patch.ccLives) livesLog.push({ ...patch.ccLives });
      },
      onDone: () => undefined,
    });
    expect(livesLog[0]).toEqual({ w: 3, b: 3 });
    // Drain until frag lands (path-reveal approach moves first).
    while (jobs.length && !livesLog.some((l) => l.b === 2)) {
      jobs.shift()!.fn();
    }
    expect(livesLog.some((l) => l.b === 2)).toBe(true);
  });

  it("path-reveal lethal ccShot projects death and starts crumple at frag impact", () => {
    let snap = parseScFen(
      "SCFEN|8/8/8/4k3/8/8/8/B6K|0|31|P|G:11:11|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "w",
        from: "a1",
        to: "h8",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    expect(
      result.resolved.pathRevealAttacks.some(
        (a) => a.kind === "ccShot" && a.livesAfter === 0,
      ),
    ).toBe(true);

    const cues = projectResolveTimeline(result);
    const pathKinds = cues.filter((c) => c.id.startsWith("pr")).map((c) => c.kind);
    expect(pathKinds).toEqual(["move", "attack", "death", "move"]);
    expect(cues.some((c) => c.kind === "death" && c.id.startsWith("prdth"))).toBe(
      true,
    );

    type Job = { ms: number; fn: () => void };
    const jobs: Job[] = [];
    const scheduler = {
      delay: (ms: number, fn: () => void) => {
        jobs.push({ ms, fn });
        return () => undefined;
      },
    };
    const playingLog: string[][] = [];
    playTimeline(result, scheduler, {
      onStart: () => undefined,
      onCommit: (patch) => {
        if (patch.playingIds) playingLog.push([...patch.playingIds]);
      },
      onDone: () => undefined,
    });
    while (jobs.length && !playingLog.some((ids) => ids.some((id) => id.startsWith("prdth")))) {
      jobs.shift()!.fn();
    }
    expect(
      playingLog.some((ids) => ids.some((id) => id.startsWith("pra")) && ids.some((id) => id.startsWith("prdth"))),
    ).toBe(true);
  });

  it("projects F gasDrop on the post-move square (move then mine)", () => {
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/8/1N2K3|11|33|P|G:22:22|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "w",
        from: "b1",
        to: "c3",
      },
    }).snapshot;
    snap = addScAction({
      snapshot: snap,
      action: { timing: "F", kind: "spiderMine", color: "w", from: "b1", to: "b1" },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    const cues = projectResolveTimeline(result);
    const drop = cues.find((c) => c.kind === "gasDrop" && c.color === "w");
    expect(drop).toMatchObject({ kind: "gasDrop", at: "c3" });
  });

  it("stamps siege tankMode on phase-1 attack cues from afterB", () => {
    let snap = parseScFen(
      "SCFEN|7k/5p2/8/8/5R2/8/8/K7|0|33|P|G:11:11|Q:w:;b:|S:f4",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "w",
        from: "f4",
        to: "f7",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    expect(result.resolved.attacks.some((a) => a.kind === "capture")).toBe(true);
    const cues = projectResolveTimeline(result);
    const atk = cues.find((c) => c.kind === "attack" && c.from === "f4");
    expect(atk).toMatchObject({ kind: "attack", tankMode: "siege" });
  });

  it.each([
    { lane: "phase1Death", toggle: true, legacy: false },
    { lane: "phase1Death", toggle: false, legacy: false },
    { lane: "approach", toggle: true, legacy: false },
    { lane: "approach", toggle: false, legacy: false },
    { lane: "phase1Death", toggle: true, legacy: true },
  ])("lands the capturing Tank mobile after $lane, F siege = $toggle, legacy replay = $legacy", ({ lane, toggle, legacy }) => {
    const visible = lane === "phase1Death";
    const remaining = visible ? ["d4"] : [];
    const snap = parseScFen(
      `SCFEN|4k2r/8/8/8/${visible ? "3R4" : "8"}/7R/8/4K3|24|11|P|G:00:33|Q:w:C=h3h8${toggle ? ",F=siegeMode:h3" : ""};b:|S:${remaining.join("")}h8`,
    );
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    if (legacy) result.next = { ...result.next, siegedTanks: ["d4"] };
    const cues = projectResolveTimeline(result);
    const death = cues.find(c => c.kind === "death" && c.at === "h8");
    expect(death).toMatchObject({ lane, piece: "r", color: "b", tankMode: "siege" });
    const gas = cues.find(c => c.kind === "gasDrop" && c.at === "h8");
    expect(!!gas).toBe(toggle);

    const jobs: Array<() => void> = [];
    let siege: readonly string[] = snap.siegedTanks ?? [];
    const frames: string[] = [];
    playTimeline(result, {
      delay: (_ms, run) => { jobs.push(run); return () => undefined; },
    }, {
      onStart: () => undefined,
      onCommit: patch => {
        siege = patch.siegedTanks ?? siege;
        if (patch.playingIds?.includes(death!.id)) expect(siege).toContain("h8");
        if (gas && patch.playingIds?.includes(gas.id)) expect(siege).toEqual(remaining);
        if (!patch.placement) return;
        const at = placementToMap(patch.placement).get("h8");
        const frame = `${at?.color ?? "-"}:${siege.join("")}`;
        if (frames.at(-1) !== frame) frames.push(frame);
      },
      onDone: () => undefined,
    });
    while (jobs.length) jobs.shift()!();
    const other = remaining.join("");
    expect(frames).toEqual([
      `b:${other}h8`, `-:${other}`, `w:${other}`, ...(toggle && !legacy ? [`w:${other}h8`] : []),
    ]);
  });

  it("clears the last siege flag when a lethal fog shot cancels F", () => {
    const result = endScTurn(parseScFen(
      "SCFEN|4k2r/4r3/8/8/8/7R/4K3/8|24|11|P|G:00:33|Q:w:C=h3h8,F=siegeMode:h3;b:C=e7e1|S:h8",
    ), { skipTurnStartChecks: true });
    expect(result.next.phase).toBe("O");
    expect(result.next.siegedTanks).toBeUndefined();
    const jobs: Array<() => void> = [];
    const commit = vi.fn();
    playTimeline(result, {
      delay: (_ms, run) => { jobs.push(run); return () => undefined; },
    }, {
      onStart: cues => expect(cues.some(c => c.kind === "gasDrop")).toBe(false),
      onCommit: commit,
      onDone: () => undefined,
    });
    while (jobs.length) jobs.shift()!();
    expect(commit).toHaveBeenLastCalledWith(expect.objectContaining({
      placement: result.next.placement, siegedTanks: [],
    }));
  });

  it("projects a death cue for lethal ccShot (command center collapse)", () => {
    // Standing check: Hoverbike threatens black Command Center at 1 HP → lethal ccShot.
    const snap = parseScFen(
      "SCFEN|8/8/8/2N5/4k3/8/7B/7K|0|31|P|G:11:11|Q:w:;b:",
    );
    const begun = beginScTurn(snap);
    expect(begun.asResolve).toBeTruthy();
    const result = begun.asResolve!;
    const lethal = result.resolved.attacks.find(
      (a) => a.kind === "ccShot" && a.livesAfter === 0,
    );
    expect(lethal).toBeTruthy();
    const cues = projectResolveTimeline(result);
    expect(
      cues.some((c) => c.kind === "death" && c.piece === "k" && c.color === "b"),
    ).toBe(true);
  });

  it("projects chase mineMissile before boom (path-collide wake)", () => {
    // Mine on a4; Tank walks a1→a8 and wakes it — chaseFrom a4 → impact a8.
    let snap = parseScFen(
      "SCFEN|7k/8/8/8/8/8/8/R3K3|0|33|P|G:11:11|M:b:a4|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "C",
        kind: "classical",
        color: "w",
        from: "a1",
        to: "a8",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    const chase = result.resolved.mineTriggers.find(
      (a) => a.kind === "mineBlast" && a.chaseFrom != null,
    );
    expect(chase).toMatchObject({
      kind: "mineBlast",
      chaseFrom: "a4",
      to: "a8",
      mineColor: "b",
    });

    const cues = projectResolveTimeline(result);
    const missileIdx = cues.findIndex((c) => c.kind === "mineMissile");
    const boomIdx = cues.findIndex(
      (c) => c.kind === "death" && c.id.startsWith("mtm"),
    );
    expect(missileIdx).toBeGreaterThanOrEqual(0);
    expect(boomIdx).toBeGreaterThan(missileIdx);
    expect(cues[missileIdx]).toMatchObject({
      kind: "mineMissile",
      from: "a4",
      to: "a8",
      color: "b",
    });

    type Job = { ms: number; fn: () => void };
    const jobs: Job[] = [];
    const scheduler = {
      delay: (ms: number, fn: () => void) => {
        jobs.push({ ms, fn });
        return () => undefined;
      },
    };
    const playingLog: string[][] = [];
    const trailLog: unknown[] = [];
    const spentLog: unknown[] = [];
    playTimeline(result, scheduler, {
      onStart: () => undefined,
      onCommit: (patch) => {
        if (patch.playingIds) playingLog.push([...patch.playingIds]);
        if (patch.mineMissileTrails !== undefined) {
          trailLog.push(patch.mineMissileTrails);
        }
        if (patch.spentMines !== undefined) spentLog.push(patch.spentMines);
      },
      onDone: () => undefined,
    });
    while (
      jobs.length &&
      !playingLog.some((ids) => ids.some((id) => id.startsWith("mm")))
    ) {
      jobs.shift()!.fn();
    }
    expect(playingLog.some((ids) => ids.some((id) => id.startsWith("mm")))).toBe(
      true,
    );
    expect(spentLog.some((s) => Array.isArray(s) && s.includes("a4"))).toBe(true);
    expect(trailLog.some((t) => Array.isArray(t) && t.length > 0)).toBe(true);
    while (jobs.length) jobs.shift()!.fn();
  });
  /**
   * A mine held back by the Extra Step blows on the marine's real destination,
   * so its cues must sit *after* the stim move and on the `afterMove` rung —
   * `farm*`, never the `arm*` (preAfterB) stamps the B phase uses.
   * // SPEC: _spec/packages/starchess-core/mine-contact.puml
   */
  it("projects a held Extra Step mine after the stim move on the afterMove rung", () => {
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/4P3/4K3|21|33|P|G:33:33|Q:w:;b:|M:w:;b:e3",
    );
    snap = addScAction({
      snapshot: snap,
      action: { timing: "C", kind: "classical", color: "w", from: "e2", to: "e3" },
    }).snapshot;
    snap = addScAction({
      snapshot: snap,
      action: { timing: "F", kind: "stimStep", color: "w", from: "e2", to: "e3" },
    }).snapshot;
    const cues = projectResolveTimeline(endScTurn(snap, { skipTurnStartChecks: true }));

    const stim = cues.findIndex((c) => c.kind === "move" && c.from === "e3" && c.to === "e4");
    const missile = cues.findIndex((c) => c.kind === "mineMissile");
    const mineDeath = cues.findIndex((c) => c.kind === "death" && "mine" in c && c.mine);
    expect(stim).toBeGreaterThanOrEqual(0);
    expect(missile).toBeGreaterThan(stim);
    expect(mineDeath).toBeGreaterThan(missile);

    const chase = cues[missile]!;
    expect(chase).toMatchObject({ from: "e3", to: "e4", lane: "mineMissile", board: "afterMove" });
    expect(cues[mineDeath]).toMatchObject({ at: "e4", spentAt: "e3", board: "afterMove" });
    // The marine dies on the tile it actually walked to.
    expect(
      cues.some((c) => c.kind === "death" && c.piece === "p" && c.at === "e4"),
    ).toBe(true);
  });
});

/**
 * A mine that dies plays a wreck on its square (`DeathMine`), and the board's
 * `showMine()` reads `spentMines` — not the death layer's `hidden`, which only
 * covers piece glyphs. Miss the commit on any lane that carries a mine death and
 * an intact mine sits under its own explosion.
 * // SPEC: _spec/apps/starchess/timeline/cue-playback.puml
 */
describe("timelinePlayer · mine wreck hides its glyph", () => {
  const SCENARIOS = [
    {
      // The `AttackMine` story case: Nd1→c3 clears c3 (phase1Death lane).
      name: "shot out by an attack",
      at: "c3",
      scfen: "SCFEN|7k/8/8/8/8/8/8/3NK3|0|33|P|G:11:11|M:b:c3|Q:w:;b:",
      action: { timing: "C", kind: "classical", color: "w", from: "d1", to: "c3" },
    },
    {
      // Gas step onto a hostile mine — `armm` on the bSpecial rung, which has
      // no batching handler and falls through to the sequential one.
      name: "stepped on during a gas step",
      at: "e3",
      scfen: "SCFEN|4k3/8/8/8/8/8/4P3/4K3|21|33|P|G:33:33|Q:w:;b:|M:w:;b:e3",
      action: { timing: "B", kind: "stimStep", color: "w", from: "e2", to: "e3" },
    },
  ] as const;

  const resolveOf = (s: (typeof SCENARIOS)[number]) =>
    endScTurn(
      addScAction({ snapshot: parseScFen(s.scfen), action: s.action }).snapshot,
      { skipTurnStartChecks: true },
    );

  for (const scenario of SCENARIOS) {
    it(`projects a mine death when ${scenario.name}`, () => {
      const boom = projectResolveTimeline(resolveOf(scenario)).find(
        (c) => c.kind === "death" && "mine" in c && c.mine,
      );
      expect(boom).toMatchObject({ at: scenario.at, piece: "n" });
    });

    it(`darkens the glyph for the wreck when ${scenario.name}`, () => {
      const jobs: Array<{ ms: number; fn: () => void }> = [];
      const spentAt: Array<readonly string[] | undefined> = [];
      playTimeline(
        resolveOf(scenario),
        {
          delay: (ms: number, fn: () => void) => {
            jobs.push({ ms, fn });
            return () => undefined;
          },
        },
        {
          onStart: () => undefined,
          onCommit: (c) => spentAt.push(c.spentMines),
          onDone: () => undefined,
        },
      );
      while (jobs.length) jobs.shift()!.fn();

      const firstSpent = spentAt.findIndex((s) => s?.includes(scenario.at));
      expect(firstSpent).toBeGreaterThanOrEqual(0);
      // Never re-lit afterwards: `undefined` keeps the prior list, so only an
      // explicit list missing the square flashes the intact glyph back.
      const relit = spentAt
        .slice(firstSpent + 1)
        .filter((s) => s !== undefined && !s.includes(scenario.at));
      expect(relit).toEqual([]);
    });
  }
});

/**
 * `Rxe5` onto an e5 holding both a unit and a mine: one shot, two things
 * destroyed. `clearOnCapture` used to swallow the mine — it left `mines` with no
 * trace on the attack, so only the unit got a cue.
 * // SPEC: _spec/packages/starchess-core/mine-contact.puml
 */
describe("timelinePlayer · capture onto a mined tile", () => {
  // Adjacent, so e5 is in sight: a fogged target takes the path-reveal route
  // instead, where the mine already had its own `prm` cue.
  const tankTakesMinedHoverbike = () =>
    endScTurn(
      addScAction({
        snapshot: parseScFen(
          "SCFEN|4k3/8/8/4n3/4R3/8/8/4K3|0|33|P|G:11:11|Q:w:;b:|M:w:;b:e5",
        ),
        action: { timing: "C", kind: "classical", color: "w", from: "e4", to: "e5" },
      }).snapshot,
      { skipTurnStartChecks: true },
    );

  it("buries the unit and the mine it stood on, both on e5", () => {
    const deaths = projectResolveTimeline(tankTakesMinedHoverbike()).filter(
      (c) => c.kind === "death" && c.at === "e5",
    );
    expect(deaths).toHaveLength(2);
    // The Hoverbike that was standing there, and the mine under it.
    expect(deaths.filter((c) => "mine" in c && c.mine)).toHaveLength(1);
    expect(deaths.filter((c) => !("mine" in c) || !c.mine)).toMatchObject([
      { piece: "n", color: "b" },
    ]);
  });

  it("does the same through fog, and the attacker lands alive", () => {
    // e1→e5 across an empty board: the Hoverbike is fogged at that range, so
    // this resolves as a phase-3 approach. The Hoverbike is still a **blocker**
    // (a mine never blocks), so it draws the shot, and that one shot takes the
    // mine under it — the tank walks in alive.
    const r = endScTurn(
      addScAction({
        snapshot: parseScFen(
          "SCFEN|4k3/8/8/4n3/8/8/8/4RK3|0|33|P|G:11:11|Q:w:;b:|M:w:;b:e5",
        ),
        action: { timing: "C", kind: "classical", color: "w", from: "e1", to: "e5" },
      }).snapshot,
      { skipTurnStartChecks: true },
    );

    // No trigger took the attacker with it.
    expect(r.resolved.pathRevealMineTriggers).toEqual([]);
    expect(placementToMap(r.next.placement).get("e5")).toEqual({
      type: "r",
      color: "w",
    });

    const cues = projectResolveTimeline(r);
    const deaths = cues.filter((c) => c.kind === "death" && c.at === "e5");
    expect(deaths).toHaveLength(2);
    expect(deaths.filter((c) => "mine" in c && c.mine)).toHaveLength(1);
    // The wreck lands before the occupy slide brings the survivor in.
    const mineIdx = cues.findIndex((c) => "mine" in c && c.mine);
    const occupy = cues.findIndex((c) => c.id.startsWith("pro"));
    expect(mineIdx).toBeGreaterThan(-1);
    expect(occupy).toBeGreaterThan(mineIdx);
  });

  it("plays both wrecks in one window and darkens the mine glyph", () => {
    const jobs: Array<{ ms: number; fn: () => void }> = [];
    const commits: Array<{
      playingIds?: readonly string[];
      spentMines?: readonly string[];
    }> = [];
    playTimeline(
      tankTakesMinedHoverbike(),
      {
        delay: (ms: number, fn: () => void) => {
          jobs.push({ ms, fn });
          return () => undefined;
        },
      },
      {
        onStart: () => undefined,
        onCommit: (c) =>
          commits.push({ playingIds: c.playingIds, spentMines: c.spentMines }),
        onDone: () => undefined,
      },
    );
    while (jobs.length) jobs.shift()!.fn();

    // Same death window: both ids play together, not one after the other.
    const together = commits.some((c) => {
      const ids = c.playingIds ?? [];
      return ids.some((i) => i.startsWith("d")) && ids.some((i) => i.startsWith("m"));
    });
    expect(together).toBe(true);
    expect(commits.some((c) => c.spentMines?.includes("e5"))).toBe(true);
  });
});
