// SPEC: _spec/classical-resolution.puml
import { createHash } from "node:crypto";
import { expect, test } from "bun:test";
import { placementToMap, resolveTurn, type ResolveTurnInput, type ResolveTurnResult } from "@chess-coach/starchess-core/engine";
import { CLASSICAL_LAYOUTS, classicalCorpus } from "./classical-corpus";
import fixture from "./fixtures/canonical-classical-resolution.json";

const stable = (value: unknown): unknown => Array.isArray(value) ? value.map(stable)
  : value !== null && typeof value === "object"
    ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([key, item]) => [key, stable(item)])) : value;

function minedDeparture({ placement, white, black, mines, ccLives }: ResolveTurnInput) {
  if (!white || !black || mines?.length !== 4 ||
    mines[0]?.at !== "d4" || mines[0].color !== "w" || mines[1]?.at !== "d4" || mines[1].color !== "b" ||
    mines[2]?.at !== black.to || mines[2].color !== "w" || mines[3]?.at !== white.to || mines[3].color !== "b") return;
  const diagonal = white.from === "c3" && black.from === "f6" && white.to === "g7" && black.to === "f5" &&
    /^7k\/8\/5p2\/8\/8\/2[BQ]5\/8\/K7$/.test(placement);
  const horizontal = white.from === "d4" && black.from === "e4" && /^[fgh]4$/.test(white.to);
  const departure = diagonal || (horizontal && black.to === "e3" && /^7k\/8\/8\/8\/3[RQ]p3\/8\/8\/K7$/.test(placement));
  const crossing = horizontal && /^[abc]4$/.test(black.to) && /^7k\/8\/8\/8\/3[RQ][rq]3\/8\/8\/K7$/.test(placement);
  if (!departure && !crossing) return;

  const board = placementToMap(placement);
  const w = { piece: board.get(white.from)!.type, color: "w" as const };
  const b = { piece: board.get(black.from)!.type, color: "b" as const };
  const arrival = { ...w, from: white.from, to: black.from };
  const exit = { ...b, from: black.from, to: crossing ? white.from : black.to };
  const empty = "7k/8/8/8/8/8/8/K7";
  const spent = { placement: empty, ccLives, mines: mines.filter(mine => mine.at !== exit.to) };
  const hit = { kind: "capture", collision: true, moveCollision: true } as const;
  const historical: ResolveTurnResult = {
    afterAttack: { placement, ccLives, mines: [...mines] },
    attacks: [], pathRevealAttacks: [], pathRevealMineTriggers: [], promotions: [], pendingCCShotsArmed: [],
    moves: [arrival, exit], afterMove: spent, afterAll: spent,
    mineTriggers: [{ kind: "mineBlast", ...exit, mineColor: "w", victim: b }],
    moveCollisions: [{ ...hit, ...arrival, victim: b, occupies: true }],
  };
  const follower = w.piece.toUpperCase();
  const settled = crossing ? { placement: empty, ccLives, mines: [...mines] } : {
    ...spent, placement: diagonal ? `7k/8/5${follower}2/8/8/8/8/K7` : `7k/8/8/8/4${follower}3/8/8/K7`,
  };
  const corrected: ResolveTurnResult = {
    ...historical, afterMove: settled, afterAll: settled,
    moves: crossing ? [{ ...arrival, to: white.from }, exit] : [exit, arrival],
    mineTriggers: crossing ? [] : historical.mineTriggers,
    moveCollisions: crossing ? [
      { ...hit, ...arrival, to: white.from, victim: b, occupies: false },
      { ...hit, ...exit, victim: w, occupies: false },
    ] : [],
  };
  return { historical, corrected, crossing };
}

fixture.layouts.forEach((layout, index) => {
  test(`classical phase matches canonical reference for ${layout.layout.join(" / ")}`, () => {
    expect(CLASSICAL_LAYOUTS[index]!.map(String)).toEqual(layout.layout);
    const hash = createHash("sha256");
    let count = 0, departures = 0, crossings = 0;
    for (const input of classicalCorpus(index)) {
      const reviewed = minedDeparture(input);
      const actual = resolveTurn(input);
      if (reviewed) {
        expect(actual).toStrictEqual(reviewed.corrected);
        if (reviewed.crossing) crossings++;
        else departures++;
      }
      hash.update(JSON.stringify(stable(reviewed?.historical ?? actual)) + "\n");
      count++;
    }
    expect(departures).toBe(index === 1 ? 2 : index === 2 ? 6 : 0);
    expect(crossings).toBe(index === 2 ? 36 : 0);
    expect(count).toBe(layout.cases);
    expect(hash.digest("hex")).toBe(layout.sha256);
  }, 30_000);
});
