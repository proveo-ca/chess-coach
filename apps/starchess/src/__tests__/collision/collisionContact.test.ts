// SPEC: _spec/apps/starchess/timeline/cue-projection.puml, _spec/apps/starchess/timeline/cue-playback.puml
import { describe, expect, it } from "vitest";

import { addScAction, endScTurn, parseScFen, placementToMap } from "@chess-coach/starchess-core";
import type { Square } from "chess.js";

import { moveDurationMs as pieceMoveDurationMs } from "~/presentation/animations/moveTiming";
import { projectileVolley } from "~/presentation/animations/projectiles";
import { CRUSH_DEATH_MS, FRAG_FLIGHT_MS, SETTLE_MS } from "~/presentation/constants";
import { TACTICAL_JUMP_APPEAR_MS, TACTICAL_JUMP_TRAVEL_MS } from "~/presentation/specials/shipTacticalJump";
import { playTimeline, projectResolveTimeline } from "~/presentation/timeline/timelinePlayer";
import { GAS_DROP_MS, moveDurationMs } from "~/presentation/timeline/timings";
import type { TimelineCommitPatch } from "~/types/match";

type Commit = { t: number; patch: TimelineCommitPatch };

/** Virtual clock: jobs run in time order, and every commit is stamped with its time. */
const play = (scfen: string, white?: { from: Square; to: Square }) => {
  let snap = parseScFen(scfen);
  if (white) {
    snap = addScAction({
      snapshot: snap,
      action: { timing: "C", kind: "classical", color: "w", from: white.from, to: white.to },
    }).snapshot;
  }
  const result = endScTurn(snap, { skipTurnStartChecks: true });
  let now = 0;
  let seq = 0;
  const jobs: { at: number; seq: number; fn: () => void; live: boolean }[] = [];
  const scheduler = {
    delay: (ms: number, fn: () => void) => {
      const job = { at: now + ms, seq: seq++, fn, live: true };
      jobs.push(job);
      return () => {
        job.live = false;
      };
    },
  };
  const commits: Commit[] = [];
  playTimeline(result, scheduler, {
    onStart: () => {},
    onCommit: (patch) => commits.push({ t: now, patch }),
    onDone: () => {},
  });
  for (let i = 0; i < 2_000; i++) {
    const live = jobs.filter((j) => j.live).sort((a, b) => a.at - b.at || a.seq - b.seq);
    const job = live[0];
    if (!job) break;
    job.live = false;
    now = job.at;
    job.fn();
  }
  return { result, cues: projectResolveTimeline(result), commits };
};

const deathIds = (cues: ReturnType<typeof projectResolveTimeline>, at: Square) =>
  cues.filter((c) => c.kind === "death" && c.at === at).map((c) => c.id);

const firstCommitPlaying = (commits: Commit[], ids: string[]) =>
  commits.find((c) => ids.some((id) => c.patch.playingIds?.includes(id)));

const slideMs = (from: Square, to: Square) => moveDurationMs(from, to, { stim: false });

const gasContact = "SCFEN|4k3/2pp4/5p2/3Pp3/4P3/b7/2P2P2/3NK3|2|33|P|G:00:11|B:2:2|Q:";

it.each([
  ["Tank and Marine wave", "SCFEN|k7/8/8/8/3p4/5p2/3RP3/4K3|23|33|P|G:33:33|B:8:8|Q:w:C=d2d4;b:C=f3e2", 2],
  ["Tank discovering a Hoverbike", "SCFEN|4k3/8/8/4n3/8/8/8/4RK3|0|33|P|G:11:11|Q:w:C=e1e5;b:", 1],
  ["Mecha discovering a lethal CC shot", "SCFEN|8/8/8/4k3/8/8/8/B6K|0|31|P|G:11:11|Q:w:C=a1h8;b:", 1],
] as const)("aligns each final projectile with the death commit for %s", (_, seed, count) => {
  const { cues, commits } = play(seed);
  const attacks = cues.filter(c => c.kind === "attack");
  expect(attacks).toHaveLength(count);
  for (const attack of attacks) {
    const start = firstCommitPlaying(commits, [attack.id])!;
    const hit = firstCommitPlaying(commits, deathIds(cues, attack.to))!;
    const rounds = projectileVolley(attack, attack.tankMode === "siege");
    expect(Math.max(...rounds.map(r => r.delay + r.flight))).toBeCloseTo(hit.t - start.t);
  }
});

it("shows both ships exploding above the surviving Marine on e4", () => {
  const { result, cues, commits } = play(
    "SCFEN|k6q/8/8/8/8/8/4P3/K6Q|21|33|P|G:00:33|Q:w:C=e2e4,F=tacticalJump:h1:e4;b:F=tacticalJump:h8:e4",
  );
  const deaths = cues.filter(c => c.kind === "death");
  expect(deaths.map(c => [c.piece, c.at])).toEqual([["q", "e4"], ["q", "e4"]]);
  const hit = firstCommitPlaying(commits, deathIds(cues, "e4"))!;
  expect(hit.patch.playingIds).toEqual(deaths.map(c => c.id));
  expect(hit.patch.placement).toBe("k7/8/8/8/4P3/8/8/K7");
  expect(hit.patch.hidden).not.toContain("e4");
  expect(result.next.placement).toBe(hit.patch.placement);
});

describe("opposing Marine gas steps", () => {
  it.each([
    ["preAfterB", "w:B=stimStep:d5:d6,C=d5d6;b:B=stimStep:d7:d6,C=e8f7"],
    ["afterMove", "w:F=stimStep:d5:d6;b:F=stimStep:d7:d6"],
  ])("plays both deaths on contact in %s", (board, orders) => {
    const { cues, commits } = play(gasContact + orders);
    const deaths = cues.filter(c => c.kind === "death");
    expect(deaths.map(d => d.color).sort()).toEqual(["b", "w"]);
    for (const death of deaths) expect(death).toMatchObject({
      piece: "p", at: "d6", collision: true, board, lane: "collision",
    });
    const moves = cues.filter(c => c.kind === "move" && c.piece === "p");
    expect(moves).toHaveLength(2);
    expect(firstCommitPlaying(commits, moves.map(m => m.id))?.patch.playingIds).toEqual(moves.map(m => m.id));
    const ids = deathIds(cues, "d6");
    const hit = firstCommitPlaying(commits, ids)!;
    expect(hit.t).toBe(GAS_DROP_MS + moveDurationMs("d5", "d6", { stim: true }));
    expect(hit.patch.playingIds).toEqual(ids);
    for (const { patch } of commits.slice(commits.indexOf(hit))) {
      if (!patch.placement) continue;
      const pieces = placementToMap(patch.placement);
      for (const square of ["d5", "d6", "d7"] as const) expect(pieces.has(square)).toBe(false);
    }
  });

  it("requires both gas deaths in one phase before replaying a collision", () => {
    const { result } = play(gasContact + "w:B=stimStep:d5:d6;b:B=stimStep:d7:d6");
    const [one, two] = result.events;
    for (const events of [
      result.events.map(({ victim: _victim, ...ev }) => ev),
      [one!, { ...two!, phase: "specialAfter" as const }],
      [one!, { ...two!, to: "e6" as const }],
      [one!, { ...two!, color: one!.color }],
      [one!, { ...two!, mineColor: "w" as const }],
    ]) {
      const cues = projectResolveTimeline({ ...result, events });
      expect(cues.some(c => c.lane === "collision")).toBe(false);
    }
  });
});

describe.each(["B", "F"])("%s gas movement before fire and deployment", phase => {
  const jumpDone = GAS_DROP_MS + TACTICAL_JUMP_TRAVEL_MS + TACTICAL_JUMP_APPEAR_MS;
  const gas = (placement: string, white: string, black: string) =>
    play(`SCFEN|${placement}|21|33|P|G:00:33|B:8:8|Q:w:${phase}=${white};b:${phase}=${black}`);

  it("lands the ship on e4 before Charon fires, then destroys it on impact", () => {
    const { cues, commits, result } = gas("k6q/8/8/3B4/8/8/8/K7", "charonMissiles:d5:e4", "tacticalJump:h8:e4");
    const shot = cues.find(c => c.kind === "attack")!;
    expect(shot).toMatchObject({ anim: "mechaCharon", from: "d5", to: "e4" });
    expect(shot).not.toHaveProperty("fizzle");
    const land = commits.find(c => c.t === GAS_DROP_MS + TACTICAL_JUMP_TRAVEL_MS && c.patch.placement)!;
    expect(placementToMap(land.patch.placement!).get("e4")).toEqual({ type: "q", color: "b" });
    expect(firstCommitPlaying(commits, [shot.id])?.t).toBe(jumpDone);
    expect(firstCommitPlaying(commits, deathIds(cues, "e4"))?.t).toBe(jumpDone + FRAG_FLIGHT_MS);
    expect(cues.filter(c => c.kind === "death")).toMatchObject([{ piece: "q", color: "b", at: "e4" }]);
    expect(result.next.placement).toBe("k7/8/8/3B4/8/8/8/K7");
  });

  it("plays an off-board miss after the ship escapes", () => {
    const { cues, commits, result } = gas("k7/8/8/3B4/4q3/8/8/K7", "charonMissiles:d5:e4", "tacticalJump:e4:h7");
    const shot = cues.find(c => c.kind === "attack")!;
    expect(shot).toMatchObject({ anim: "mechaCharon", from: "d5", to: "h1", fizzle: true });
    expect(firstCommitPlaying(commits, [shot.id])?.t).toBe(jumpDone);
    expect(cues.some(c => c.kind === "death")).toBe(false);
    expect(placementToMap(result.next.placement).get("h7")).toEqual({ type: "q", color: "b" });
  });

  it("volley misses a ship deployed only after the missiles fly past", () => {
    const { cues, commits } = gas("8/8/8/3B1k2/8/8/8/K7", "charonMissiles:d5:e4", "deploy:f5:e4:q");
    const shot = cues.find(c => c.kind === "attack")!;
    const drop = cues.find(c => c.kind === "deploy")!;
    expect(shot).toMatchObject({ anim: "mechaCharon", fizzle: true });
    expect(drop).toMatchObject({ at: "e4", piece: "q", color: "b" });
    expect(firstCommitPlaying(commits, [drop.id])?.t).toBe(GAS_DROP_MS + FRAG_FLIGHT_MS);
    expect(cues.some(c => c.kind === "death")).toBe(false);
  });

  it.each([
    ["8", ["b", "n"]],
    ["4r3", ["b", "n", "r"]],
  ] as const)("explodes both deployments and any occupant on e4 (rank four %s)", (rank, losses) => {
    const { cues, commits } = gas(`8/8/8/5k2/${rank}/3K4/8/8`, "deploy:d3:e4:n", "deploy:f5:e4:b");
    const drops = cues.filter(c => c.kind === "deploy");
    const deaths = cues.filter(c => c.kind === "death");
    expect(drops.map(c => c.piece).sort()).toEqual(["b", "n"]);
    expect(deaths.map(c => c.piece).sort()).toEqual(losses);
    expect(deaths.every(c => c.at === "e4" && c.lane === "crush")).toBe(true);
    const start = firstCommitPlaying(commits, drops.map(c => c.id))!;
    const hit = firstCommitPlaying(commits, deaths.map(c => c.id))!;
    expect(hit.t - start.t).toBe(CRUSH_DEATH_MS);
    expect(hit.patch.playingIds).toEqual(expect.arrayContaining([...drops, ...deaths].map(c => c.id)));
    expect(placementToMap(start.patch.placement!).has("e4")).toBe(false);
  });

  it.each([
    ["p", "k7/8/8/3Kp3/8/8/8/8", "stimStep:e5:e4", GAS_DROP_MS + moveDurationMs("e5", "e4", { stim: true })],
    ["q", "k6q/8/8/3K4/8/8/8/8", "tacticalJump:h8:e4", jumpDone],
  ] as const)("lands the %s before the Hoverbike crushes it", (piece, board, order, landing) => {
    const { cues, commits } = gas(board, "deploy:d5:e4:n", order);
    const deploy = cues.find(c => c.kind === "deploy")!;
    expect(deploy).toMatchObject({ piece: "n", at: "e4" });
    expect(firstCommitPlaying(commits, [deploy.id])?.t).toBe(landing);
    expect(cues.filter(c => c.kind === "death")).toMatchObject([{ lane: "crush", piece, color: "b", at: "e4" }]);
    expect(firstCommitPlaying(commits, deathIds(cues, "e4"))?.t).toBe(landing + CRUSH_DEATH_MS);
  });

  it.each([
    ["p", "k6q/8/8/8/8/4P3/8/K7", "stimStep:e3:e4", 1],
    ["q", "k6q/8/8/8/8/8/8/KQ6", "tacticalJump:b1:e4", 2],
  ] as const)("pairs a %s with the opposing jump at contact", (piece, board, order, trailCount) => {
    const { cues, commits } = gas(board, order, "tacticalJump:h8:e4");
    const movers = cues.filter(c => c.kind === "move");
    expect(movers).toHaveLength(2);
    const start = firstCommitPlaying(commits, movers.map(c => c.id))!;
    expect(start.patch.playingIds).toHaveLength(2);
    expect(start.patch.jumpTrails).toHaveLength(trailCount);
    const deaths = cues.filter(c => c.kind === "death");
    expect(deaths.map(c => c.piece).sort()).toEqual([piece, "q"]);
    expect(deaths.every(c => c.at === "e4" && c.collision)).toBe(true);
    const hit = firstCommitPlaying(commits, deaths.map(c => c.id))!;
    expect(hit.t).toBe(jumpDone);
    expect(hit.patch.playingIds).toEqual(deaths.map(c => c.id));
    expect(hit.patch.placement).toBe("k7/8/8/8/8/8/8/K7");
  });
});

describe("move-phase collisions meet at the contact square", () => {
  it("defense-4: Mecha e5→h2 and Tank e2→h2 die on h2 the moment they meet, not after parking", () => {
    const { cues, commits } = play(
      "SCFEN|k7/8/8/4B3/8/8/4r3/5NPK|1|13|P|G:11:11|Q:w:;b:C=e2h2",
      { from: "e5", to: "h2" },
    );
    const movers = cues.filter((c) => c.kind === "move");
    expect(movers.map((m) => (m.kind === "move" ? `${m.from}${m.to}` : "")).sort()).toEqual(["e2h2", "e5h2"]);
    const deaths = cues.filter((c) => c.kind === "death" && c.at === "h2");
    expect(deaths).toHaveLength(2);
    expect(deaths.every((d) => d.kind === "death" && d.collision)).toBe(true);

    const contact = Math.max(slideMs("e5", "h2"), slideMs("e2", "h2"));
    const start = firstCommitPlaying(commits, deathIds(cues, "h2"))!;
    expect(start.t).toBe(contact);
    expect(start.t).toBeLessThan(contact + SETTLE_MS);

    const moverIds = movers.map((m) => m.id);
    expect(moverIds.some((id) => start.patch.playingIds?.includes(id))).toBe(false);
    const board = placementToMap(start.patch.placement!);
    expect(board.has("e5")).toBe(false);
    expect(board.has("e2")).toBe(false);
  });

  it("leaper vs slider: a Hoverbike and a Tank landing on h3 die when the later one touches down", () => {
    const { cues, commits } = play(
      "SCFEN|k7/8/7r/8/8/8/5N2/K7|1|33|P|G:11:11|Q:w:;b:C=h6h3",
      { from: "f2", to: "h3" },
    );
    const ids = deathIds(cues, "h3");
    expect(ids).toHaveLength(2);
    const contact = Math.max(pieceMoveDurationMs("f2", "h3", "n"), slideMs("h6", "h3"));
    expect(firstCommitPlaying(commits, ids)!.t).toBe(contact);
  });

  it("a Command Center taking a unit at contact: only the unit dies, the Command Center lands", () => {
    const { cues, commits } = play(
      "SCFEN|k7/8/8/8/8/4r3/8/3K4|1|33|P|G:11:11|Q:w:;b:C=e3e2",
      { from: "d1", to: "e2" },
    );
    const deaths = cues.filter((c) => c.kind === "death" && c.at === "e2");
    expect(deaths.map((d) => (d.kind === "death" ? `${d.color}${d.piece}` : ""))).toEqual(["br"]);
    const start = firstCommitPlaying(commits, deaths.map((d) => d.id))!;
    expect(start.t).toBe(Math.max(slideMs("e3", "e2"), slideMs("d1", "e2")));
    const last = [...commits].reverse().find((c) => c.patch.placement != null)!;
    const board = placementToMap(last.patch.placement!);
    expect(board.get("e2")).toMatchObject({ type: "k", color: "w" });
    expect(board.has("e3")).toBe(false);
  });

  it("a wave without a collision keeps its settle pacing", () => {
    const { cues, commits } = play(
      "SCFEN|k7/8/8/8/8/8/4R3/7K|1|33|P|G:11:11|Q:w:;b:",
      { from: "e2", to: "e5" },
    );
    expect(cues.some((c) => c.kind === "death")).toBe(false);
    const handBack = commits.find((c) => c.patch.placement != null && placementToMap(c.patch.placement).has("e5"))!;
    expect(handBack.t).toBe(slideMs("e2", "e5") + SETTLE_MS);
  });
});
