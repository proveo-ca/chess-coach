// SPEC: _spec/apps/starchess/architecture/board-entities.puml, _spec/apps/starchess/timeline/cue-playback.puml
import { ANIM_BY_PIECE } from "~/presentation/animations/attackAnim";
import { squareCenterPx, vecBetween } from "~/presentation/animations/boardGeom";
import { impactMsFor } from "~/presentation/animations/impactTiming";
import type { AttackCue } from "~/types/cues";

const MS_PER_SQUARE = 25;
const RIFLE_INTERVAL = 75;
const GATLING_INTERVAL = 30;
const GATLING_SPREAD = [0.12, 0.05, 0.19, 0.09, 0.16, 0.04];

export const projectileVolley = (cue: AttackCue, sieged: boolean) => {
  const weapon = cue.anim ?? ANIM_BY_PIECE[cue.piece];
  if (cue.fizzle || sieged || cue.from === cue.to) return [];
  const { df, dr } = vecBetween(cue.from, cue.to);
  const distance = Math.hypot(df, dr);
  const ux = df / distance;
  const uy = -dr / distance;
  const impact = cue.projectileImpactMs ?? impactMsFor(weapon);

  // Coordinates in squares relative to the shooter's center.
  const shot = (barrel: number, x: number, y: number, offset: number) => {
    const dx = df - uy * offset - x;
    const dy = -dr + ux * offset - y;
    const flight = Math.hypot(dx, dy) * MS_PER_SQUARE;
    return { barrel, x, y, dx, dy, flight, delay: impact - flight };
  };

  switch (weapon) {
    case "marineRifle": {
      const rifle = dr > 0
        ? shot(0, Math.sign(df) * 0.17 + ux * 0.24, -0.07 + uy * 0.24, 0)
        : shot(0, ux * 0.36, 0.11 + uy * 0.36, 0);
      const interval = Math.min(RIFLE_INTERVAL, rifle.delay / 2);
      return [2, 1, 0].map(i => ({ ...rifle, delay: rifle.delay - i * interval }));
    }
    case "mechaGatlings": {
      const rounds = GATLING_SPREAD.flatMap(spread => [-1, 1].map((side, barrel) =>
        shot(barrel, side * 0.25 + ux * 0.24, -0.13 + uy * 0.24, side * Math.sign(dr) * spread),
      ));
      const gaps = GATLING_SPREAD.length - 1;
      const interval = Math.min(GATLING_INTERVAL, Math.min(...rounds.map(r => r.delay)) / gaps);
      return rounds.map((r, i) => ({ ...r, delay: r.delay - (gaps - Math.floor(i / 2)) * interval }));
    }
    case "tankBattery":
      return [-0.055, 0.055].map((lane, barrel) =>
        shot(barrel, ux * 0.26 - uy * lane, uy * 0.26 + ux * lane, lane),
      );
    default:
      return [];
  }
};

export const muzzleTiming = (rounds: ReturnType<typeof projectileVolley>) => {
  if (!rounds.length) return {};
  const first = rounds[0]!;
  const far = rounds.find(r => r.barrel === 1);
  const next = rounds.find((r, i) => i > 0 && r.barrel === first.barrel);
  return {
    "--fire-start": `${first.delay}ms`,
    ...(far && { "--far-start": `${far.delay}ms` }),
    ...(next && { "--fire-gap": `${next.delay - first.delay}ms` }),
  };
};

export const projectileStyle = (
  cue: AttackCue,
  round: ReturnType<typeof projectileVolley>[number],
  width: number,
  height: number,
) => {
  const origin = squareCenterPx(cue.from, width, height);
  const dx = round.dx * width / 8;
  const dy = round.dy * height / 8;
  return {
    left: `${origin.x + round.x * width / 8}px`,
    top: `${origin.y + round.y * height / 8}px`,
    rotate: `${Math.atan2(dy, dx)}rad`,
    "--shot-span": `${Math.hypot(dx, dy)}px`,
    "animation-duration": `${round.flight}ms`,
    "animation-delay": `${round.delay}ms`,
  };
};
