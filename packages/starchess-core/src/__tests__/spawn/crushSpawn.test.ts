// SPEC: _spec/packages/starchess-core/gas-phase-vacancy.puml
import { describe, expect, it } from "vitest";

import {
  ScValidateError,
  addScAction,
  assertActionDeep,
  endScTurn,
  parseScFen,
  spawnCCAnchor,
  type ScActionInput,
} from "../../index.ts";
import { endWithJournal, seedCausalState } from "../../engine/causal-producer";

describe("deployment onto a Marine using gas", () => {
  const queue = (placement: string, ...orders: ScActionInput[]) => {
    let snapshot = parseScFen(`SCFEN|${placement}|11|33|P|G:22:22|B:4:4|Q:w:;b:`);
    for (const action of orders) snapshot = addScAction({ snapshot, action }).snapshot;
    return snapshot;
  };

  for (const timing of ["B", "F"] as const) {
    it.each([
      ["w", "b", "e4", "d4", "d3", "4k3/8/8/8/3pK3/8/8/8", "4k3/8/8/8/3NK3/3p4/8/8"],
      ["b", "w", "e5", "d5", "d6", "8/8/8/3Pk3/8/8/8/4K3", "8/8/3P4/3nk3/8/8/8/4K3"],
    ] as const)(`${timing} keeps the %s drop on the vacated square`, (color, enemy, cc, at, to, start, end) => {
      const snapshot = queue(start,
        { timing, kind: "deploy", color, from: cc, to: at, unit: "n" },
        { timing, kind: "stimStep", color: enemy, from: at, to },
      );
      const result = endScTurn(snapshot);
      expect(result.afterB.placement).toBe(timing === "B" ? end : start);
      expect(result.next.placement).toBe(end);
      expect(timing === "B" ? result.bMoves : result.fMoves).toEqual([
        { from: at, to, color: enemy, piece: "p" },
      ]);
      const drop = result.events.find(e => e.kind === "deploy");
      expect(drop).toMatchObject({ color, from: cc, to: at, unit: "n" });
      expect(drop?.victim).toBeUndefined();
      const { result: native, journal } = endWithJournal(snapshot, seedCausalState(snapshot));
      expect(native).toEqual(result);
      expect(journal.events.filter(e => e.kind !== "visibility").map(e => e.kind)).toEqual([
        "unit-moved", "unit-created", "deployment-resolved",
      ]);
    });
  }

  it("resolves a gas chain before dropping on its trailing Marine", () => {
    const result = endScTurn(queue("4k3/8/8/8/3pK3/3p4/8/8",
      { timing: "B", kind: "deploy", color: "w", from: "e4", to: "d4", unit: "p" },
      { timing: "B", kind: "stimStep", color: "b", from: "d3", to: "d2" },
      { timing: "B", kind: "stimStep", color: "b", from: "d4", to: "d3" },
    ));
    expect(result.afterB.placement).toBe("4k3/8/8/8/3PK3/3p4/3p4/8");
  });

  it.each([
    ["w", "b", "e4", "d5", "d4", "d3", "4k3/8/8/3p4/3pK3/8/8/8", "4k3/8/8/8/3NK3/3p4/8/8"],
    ["b", "w", "e5", "d4", "d5", "d6", "8/8/8/3Pk3/3P4/8/8/4K3", "8/8/3P4/3nk3/8/8/8/4K3"],
  ] as const)("%s deploy crushes only the Marine following into the target", (color, enemy, cc, tail, at, to, start, end) => {
    const snapshot = queue(start,
      { timing: "B", kind: "deploy", color, from: cc, to: at, unit: "n" },
      { timing: "B", kind: "stimStep", color: enemy, from: at, to },
      { timing: "B", kind: "stimStep", color: enemy, from: tail, to: at },
    );
    const state = seedCausalState(snapshot);
    const { result, journal } = endWithJournal(snapshot, state);
    expect(result.afterB.placement).toBe(end);
    expect(result.events.find(e => e.kind === "deploy")?.victim).toEqual({ color: enemy, type: "p" });
    const follower = state.entities.find(e => e.square === tail);
    expect(journal.events.filter(e => e.kind === "unit-destroyed")).toMatchObject([
      { entity: { id: follower!.id, square: at } },
    ]);
  });

  it.each([
    ["4K3", "4k3/8/8/8/3N4/3pK3/8/8", undefined],
    ["3PK3", "4k3/8/8/8/3N4/3PK3/8/8", { color: "b", type: "p" }],
  ] as const)("checks the actual post-move F departure with rank three %s", (rank, end, victim) => {
    const snapshot = queue(`4k3/8/8/3p4/8/${rank}/8/8`,
      { timing: "F", kind: "deploy", color: "w", from: "e3", to: "d4", unit: "n" },
      { timing: "C", kind: "classical", color: "b", from: "d5", to: "d4" },
      { timing: "F", kind: "stimStep", color: "b", from: "d5", to: "d4" },
    );
    const result = endScTurn(snapshot);
    expect(result.next.placement).toBe(end);
    expect(result.events.find(e => e.kind === "deploy")?.victim).toEqual(victim);
  });

  it("crushes a Marine whose gas step belongs to the later phase", () => {
    const result = endScTurn(queue("4k3/8/8/8/3pK3/8/8/8",
      { timing: "B", kind: "deploy", color: "w", from: "e4", to: "d4", unit: "b" },
      { timing: "F", kind: "stimStep", color: "b", from: "d4", to: "d3" },
    ));
    expect(result.next.placement).toBe("4k3/8/8/8/3BK3/8/8/8");
    expect(result.events.find(e => e.kind === "deploy")?.victim).toEqual({ type: "p", color: "b" });
  });
});

describe("crush spawn (deploy onto enemy)", () => {
  it("allyOccupied blocks only Command Centers (ally and enemy non-Command Centers crushable)", () => {
    // White K e1, black n d1 adjacent, white R d2 adjacent.
    const snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/3R4/3nK3|1|33|P|G:11:11|Q:w:;b:",
    );
    const { commandCenter, occupied, allyOccupied } = spawnCCAnchor(snap, "w", "B");
    expect(commandCenter).toBe("e1");
    expect(occupied.has("d1")).toBe(true); // any unit blocks the raw ring...
    expect(allyOccupied.has("d1")).toBe(false); // ...but enemy non-Command Center stays deployable
    expect(allyOccupied.has("d2")).toBe(false); // ally non-Command Center is now deployable (replaced)
    expect(allyOccupied.has("e1")).toBe(true); // own Command Center blocks
    expect(allyOccupied.has("e2")).toBe(false);
  });

  it("validation allows spawn onto an enemy or ally square and rejects any Command Center", () => {
    const snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/8/R2nK3|1|33|P|G:11:11|Q:w:;b:",
    );
    expect(() =>
      assertActionDeep(snap, {
        timing: "B",
        kind: "deploy",
        color: "w",
        from: "e1",
        to: "d1", // enemy Hoverbike — legal crush
        unit: "p",
      }),
    ).not.toThrow();
    const allySnap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/3R4/4K3|1|33|P|G:11:11|Q:w:;b:",
    );
    expect(() =>
      assertActionDeep(allySnap, {
        timing: "B",
        kind: "deploy",
        color: "w",
        from: "e1",
        to: "d2", // own Tank — legal ally crush (replaced)
        unit: "p",
      }),
    ).not.toThrow();

    // Adjacent enemy Command Center must also be blocked
    const ccSnap = parseScFen(
      "SCFEN|8/8/8/8/8/8/4k3/4K3|1|33|P|G:11:11|Q:w:;b:",
    );
    expect(() =>
      assertActionDeep(ccSnap, {
        timing: "B",
        kind: "deploy",
        color: "w",
        from: "e1",
        to: "e2",
        unit: "p",
      }),
    ).toThrow(ScValidateError);
  });

  it("endScTurn crushes the enemy and records the victim on the spawn event", () => {
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/8/R2nK3|1|33|P|G:11:11|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "B",
        kind: "deploy",
        color: "w",
        from: "e1",
        to: "d1",
        unit: "p",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    // Marine landed on d1; enemy Hoverbike gone.
    expect(result.afterB.placement).toBe("4k3/8/8/8/8/8/8/R2PK3");
    const spawn = result.events.find(
      (ev) => ev.kind === "deploy" && ev.phase === "specialBefore",
    );
    expect(spawn).toBeDefined();
    expect(spawn!.victim).toEqual({ type: "n", color: "b" });
    // The crush never reached the resolve phase (no black pieces left to act).
    expect(result.next.placement).toContain("P");
  });

  it("F spawn crushes an enemy occupant after classical resolves", () => {
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/3n4/4K3|1|33|P|G:11:11|B:3:3|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "F",
        kind: "deploy",
        color: "w",
        from: "e1",
        to: "d2", // enemy Hoverbike d2, adjacent to Command Center e1
        unit: "p",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    expect(result.events.find((ev) => ev.kind === "deploy")).toMatchObject({
      phase: "specialAfter",
      victim: { type: "n", color: "b" },
    });
    expect(result.next.placement.split("/")[6]).toContain("P");
  });

  it("endScTurn replaces an ally occupant and records the ally victim", () => {
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/3R4/4K3|1|33|P|G:11:11|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "B",
        kind: "deploy",
        color: "w",
        from: "e1",
        to: "d2", // own Tank — replaced by deployed marine
        unit: "p",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    expect(result.afterB.placement).toBe("4k3/8/8/8/8/8/3P4/4K3");
    const spawn = result.events.find(
      (ev) => ev.kind === "deploy" && ev.phase === "specialBefore",
    );
    expect(spawn).toBeDefined();
    expect(spawn!.victim).toEqual({ type: "r", color: "w" });
  });

  it("F spawn replaces an ally occupant after classical resolves", () => {
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/3R4/4K3|1|33|P|G:11:11|B:3:3|Q:w:;b:",
    );
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "F",
        kind: "deploy",
        color: "w",
        from: "e1",
        to: "d2", // own Tank d2, adjacent to Command Center e1
        unit: "n",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    expect(result.events.find((ev) => ev.kind === "deploy")).toMatchObject({
      phase: "specialAfter",
      victim: { type: "r", color: "w" },
      unit: "n",
    });
    expect(result.next.placement.split("/")[6]).toContain("N");
  });

  it("mined ally deploy records both crush victim and mine blast", () => {
    let snap = parseScFen(
      "SCFEN|4k3/8/8/8/8/8/3R4/4K3|1|33|P|G:11:11|Q:w:;b:",
    );
    snap = { ...snap, mines: [{ at: "d2", color: "b" }] };
    snap = addScAction({
      snapshot: snap,
      action: {
        timing: "B",
        kind: "deploy",
        color: "w",
        from: "e1",
        to: "d2",
        unit: "p",
      },
    }).snapshot;
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    const spawn = result.events.find(
      (ev) => ev.kind === "deploy" && ev.phase === "specialBefore",
    );
    expect(spawn).toMatchObject({
      victim: { type: "r", color: "w" },
      mineColor: "b",
    });
  });

  it("spawn onto an empty adjacent square carries no victim", () => {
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
    const result = endScTurn(snap, { skipTurnStartChecks: true });
    const spawn = result.events.find(
      (ev) => ev.kind === "deploy" && ev.phase === "specialBefore",
    );
    expect(spawn!.victim).toBeUndefined();
  });
});
