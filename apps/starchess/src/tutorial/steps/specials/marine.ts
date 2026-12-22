// SPEC: _spec/apps/starchess/architecture/storybook-projection.puml, _spec/packages/starchess-core/gas-phase-vacancy.puml
import type { TutorialStoryScript } from "~/tutorial/tutorialScript";

export const marine = {
  id: "marine",
  title: "Marine",
  board: {
    scfen: "SCFEN|7k/8/8/8/8/4P3/3P4/4K3|1|33|P|G:11:11|Q:w:;b:",
    stored: 4,
    endTurnAfterQueue: "moveAndSpecial",
    armTimer: false,
    docs: "Move first and give the Marine an Extra Step from its new square. On the next turn use gas first, then move the ghost.",
  },
  comment: "Order a Marine to move.",
  emotion: "idle",
  completeWhen: {
    kind: "scfen",
    re: /SCFEN\|[^|]+\|(?:[3-9]|\d\d+)\|/,
  },
  /*
   * Four beats across two turns — turn 1 moves then gasses, turn 2
   * gasses then moves off the ghost. First match wins, so these run
   * most-specific first. The seed opens on SCFEN turn 1, so the second
   * window is turn field `2` and the lesson ends on field `3`.
   */
  beats: [
    {
      // Turn-2 gas queued — the transparent ghost marks where the Marine
      // lands after the Extra Step; the follow-up classical starts there.
      when: { kind: "scfen", re: /^(?=SCFEN\|[^|]+\|2\|)(?=.*[BF]=stimStep:)/ },
      say: "Now click that gas-ghost Marine and queue a move intent",
      emotion: "watching",
      mark: { squares: ["e5"], arrows: [{ from: "e4", to: "e5" }] },
    },
    {
      // Turn-1 gas queued, before or after the move.
      when: { kind: "scfen", re: /^(?=SCFEN\|[^|]+\|1\|)(?=.*[BF]=stimStep:)/ },
      say: "Your Marine can step into a square an ally just left. With two Marines in a file, give the front one gas first.",
      emotion: "watching",
    },
    {
      // Second planning window, no gas yet — teach the slip-away.
      turn: 2,
      say: "Now the slipping away technique, drop a gas canister in your Marine",
      emotion: "scanning",
      mark: { gasSquares: ["e3"] },
    },
    {
      // Turn-1 classical queued from a Marine square (d2 / e3 on this
      // seed); the King on e1 cannot match. First match wins, so once
      // gas is queued the cheer above takes over.
      when: { kind: "scfen", re: /^(?=SCFEN\|[^|]+\|1\|)(?=.*Q:w:[^;]*C=[de][23])/ },
      say: "Drag gas onto the transparent Marine. After a move or capture, it steps forward from its new square.",
      emotion: "idle",
    },
    {
      when: { kind: "scfen", re: /^(?=SCFEN\|[^|]+\|1\|)(?!.*[BF]=stimStep:)(?=.*Q:w:[^;]*C=)/ },
      mark: { gasOnMoveGhost: true },
    },
    {
      turn: 1,
      mark: { squares: ["d4"], arrows: [{ from: "d2", to: "d4" }] },
    },
    {
      mark: { squares: [] },
    },
  ],
} satisfies TutorialStoryScript;
