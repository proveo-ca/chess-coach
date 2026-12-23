// SPEC: _spec/apps/starchess/timeline/cue-projection.puml, _spec/apps/starchess/architecture/board-entities.puml
import { cleanup, render } from "@solidjs/testing-library";
import { afterEach, describe, expect, it } from "vitest";

import { AttackAnimation } from "~/presentation/animations/components/AttackAnimation";
import { projectileVolley } from "~/presentation/animations/projectiles";
import type { AttackCue } from "~/types/cues";

afterEach(cleanup);

describe("Normal attack projectiles", () => {
  const shot: AttackCue = { id: "shot", piece: "r", color: "w", from: "a1", to: "a8" };

  it("delays shorter flights and keeps the same speed from muzzle to impact", () => {
    const far = projectileVolley(shot, false)[0]!;
    const near = projectileVolley({ ...shot, to: "a2" }, false)[0]!;
    expect(near.delay - far.delay).toBeCloseTo(6 * 25);
    for (const round of [far, near]) expect(round.delay + round.flight).toBeCloseTo(220);
    const rifle = projectileVolley({ ...shot, piece: "p", from: "d2", to: "e3" }, false);
    expect(rifle).toHaveLength(3);
    expect(new Set(rifle.map(r => r.delay)).size).toBe(3);
    expect(rifle[2]!.delay + rifle[2]!.flight).toBeCloseTo(250);
    for (const round of [far, near, ...rifle]) {
      expect(round.flight / Math.hypot(round.dx, round.dy)).toBeCloseTo(25);
    }
  });

  it.each([["a1", "h8"], ["h8", "a1"], ["h1", "a8"], ["a8", "h1"]] as const)(
    "fits two distinct six-shot streams across the full %s → %s diagonal",
    (from, to) => {
      const shots = projectileVolley({ ...shot, from, to, piece: "b" }, false);
      const direction = from[0] === "a" ? 1 : -1;
      for (const barrel of [0, 1]) {
        const rounds = shots.filter(r => r.barrel === barrel);
        expect(rounds).toHaveLength(6);
        expect(new Set(rounds.map(r => r.dx)).size).toBe(6);
        expect(rounds.every(r => r.delay >= 0 && r.flight + r.delay <= 250)).toBe(true);
        expect(rounds[5]!.delay + rounds[5]!.flight).toBeCloseTo(250);
        for (const r of rounds) {
          expect(r.flight / Math.hypot(r.dx, r.dy)).toBeCloseTo(25);
          expect(Math.abs(r.x + r.dx - direction * 7)).toBeLessThan(0.2);
        }
      }
      expect(shots[0]!.x).toBeLessThan(shots[1]!.x);
    },
  );

  it("leaves Command Centers, siege, specials and Marine misses on their own effects", () => {
    const cues: AttackCue[] = [
      { ...shot, id: "cc", piece: "k", to: "a2" },
      { ...shot, id: "siege", tankMode: "siege" },
      { ...shot, id: "missiles", piece: "b", to: "h8", anim: "mechaCharon" },
      { ...shot, id: "miss", piece: "p", to: "b2", fizzle: true },
      { ...shot, id: "bike", piece: "n", to: "c2" },
      { ...shot, id: "ship", piece: "q" },
    ];
    const { container } = render(() => <AttackAnimation cues={cues} boardWidth={400} boardHeight={400} />);
    expect(container.querySelector("[data-part='projectile']")).toBeNull();
    expect(container.querySelector("[data-attack-anim='ccDualCannon'] [data-part='cannon-flash']")).not.toBeNull();
    expect(container.querySelectorAll("[data-charon-missile]")).toHaveLength(2);
    expect(container.querySelector("[data-part='marine-miss']")).not.toBeNull();
  });
});

describe("Marine misses", () => {
  const shot: AttackCue = { id: "a0", piece: "p", color: "w", from: "e2", to: "d3" };

  it("aims at the empty square and puts the question over the shooter", () => {
    const { container } = render(() =>
      <AttackAnimation cues={[{ ...shot, fizzle: true }]} boardWidth={400} boardHeight={400} />);
    expect(container.querySelector("[data-square='d3']")).not.toBeNull();
    const marine = container.querySelector("[data-square='e2'][data-attack-anim='marineRifle']");
    expect(marine?.querySelector("[data-part='muzzle-flash']")).not.toBeNull();
    expect(marine?.querySelector("[data-part='marine-miss']")?.textContent).toBe("?");
  });

  it("leaves hits, dying Marines and Charon misses free of question bubbles", () => {
    const { container } = render(() => <AttackAnimation
      cues={[shot, { ...shot, id: "a1", fizzle: true },
        { ...shot, id: "ch1", piece: "b", anim: "mechaCharon", fizzle: true }]}
      dyingIds={{ a1: true }} boardWidth={400} boardHeight={400}
    />);
    expect(container.querySelector("[data-part='marine-miss']")).toBeNull();
  });
});

describe("Charon missiles after a Tactical Jump", () => {
  const volley = (fizzle: boolean) => {
    const shot: AttackCue = {
      id: "ch0", color: "w", piece: "b", anim: "mechaCharon",
      from: "d5", to: fizzle ? "h1" : "e4", fizzle,
    };
    const { container } = render(() => <AttackAnimation cues={[shot]} boardWidth={400} boardHeight={400} />);
    expect(container.querySelectorAll("[data-charon-missile]")).toHaveLength(2);
    return container.querySelector<HTMLElement>('[class*="charonImpact"]');
  };

  it("centers the burst over the incoming ship on e4", () => {
    const burst = volley(false);
    expect(burst?.style.left).toBe("225px");
    expect(burst?.style.top).toBe("225px");
  });

  it("sends both missiles off-board without a burst when the ship escapes", () => {
    expect(volley(true)).toBeNull();
  });
});

const CC_SHOT: AttackCue = {
  id: "a0",
  piece: "k",
  color: "w",
  from: "e1",
  to: "e3",
};

const damageOf = (cues: readonly AttackCue[]) => {
  const { container } = render(() => (
    <AttackAnimation cues={cues} boardWidth={400} boardHeight={400} />
  ));
  return container
    .querySelector("[data-cc-damage]")!
    .getAttribute("data-cc-damage");
};

/**
 * `visibleCCDamageCues` drops the persistent slot for a square an attack hull
 * owns (`attackFrom`), so the shot hull is the only thing drawing that CC —
 * a pristine hull there means the Command Center goes full HP for the length of the shot.
 * // SPEC: _spec/apps/starchess/architecture/board-entities.puml
 */
describe("AttackAnimation · Command Center hull", () => {
  it("burns at the cue's damage state instead of pristine", () => {
    expect(damageOf([{ ...CC_SHOT, damage: "smallFire", seed: 0x77 }])).toBe(
      "smallFire",
    );
  });

  it("stays pristine for an undamaged Command Center", () => {
    expect(damageOf([CC_SHOT])).toBe("pristine");
  });
});

/**
 * The frag boom and the Ship's laser are the firing player's own colours, so
 * every cue element that paints them carries the tint. It cannot live on the
 * layer root: a phase-1 window plays both sides' shots at once.
 * // SPEC: _spec/apps/starchess/architecture/board-entities.puml
 */
describe("AttackAnimation · team tint", () => {
  const tintsOf = (cues: readonly AttackCue[]): Set<string> => {
    const { container } = render(() => (
      <AttackAnimation cues={cues} boardWidth={400} boardHeight={400} />
    ));
    return new Set(
      [...container.querySelectorAll<HTMLElement>("div")]
        .map((el) => el.style.getPropertyValue("--team-tint"))
        .filter((v) => v !== ""),
    );
  };

  it("tints the Hoverbike frag from the shooter", () => {
    expect(tintsOf([{ id: "a0", piece: "n", color: "w", from: "e4", to: "e6" }])).toEqual(
      new Set(["#3b7dd8"]),
    );
    expect(tintsOf([{ id: "a0", piece: "n", color: "b", from: "e8", to: "e6" }])).toEqual(
      new Set(["#a22"]),
    );
  });

  it("tints the Ship's laser from the shooter", () => {
    expect(tintsOf([{ id: "a0", piece: "q", color: "b", from: "d8", to: "d4" }])).toEqual(
      new Set(["#a22"]),
    );
  });

  it("keeps the two sides' tints apart in one phase-1 window", () => {
    // Why the tint cannot live on the layer root: both shots play at once.
    expect(
      tintsOf([
        { id: "a0", piece: "q", color: "w", from: "d1", to: "d5" },
        { id: "a1", piece: "q", color: "b", from: "d8", to: "d4" },
      ]),
    ).toEqual(new Set(["#3b7dd8", "#a22"]));
  });
});

/**
 * Siege shelling (empty ground) has no victim and emits no death cue — the
 * HE fireball must still play off the attack cue alone, or vacated squares
 * resolve silently.
 */
describe("AttackAnimation · siege shelling", () => {
  it("plays the HE impact for a victimless siege shot", () => {
    const { container } = render(() => (
      <AttackAnimation
        cues={[{ id: "a0", piece: "r", color: "w", from: "d4", to: "d2", tankMode: "siege" }]}
        boardWidth={400}
        boardHeight={400}
      />
    ));
    expect(container.querySelector('[class*="tankImpact"]')).not.toBeNull();
  });
});
