// SPEC: _spec/apps/starchess/architecture/storybook-projection.puml, _spec/packages/starchess-core/gas-phase-vacancy.puml
import type { TutorialStoryScript } from "~/tutorial/tutorialScript";

export const livePlayDefense6 = {
  id: "live-play-defense-6",
  title: "Ship Snipe Defense",
  board: {
    scfen: "SCFEN|7k/8/8/3q4/4B3/8/5b1P/4N2K|21|13|P|G:30:33|Q:w:;b:F=tacticalJump:d5:f1",
    stored: 0,
    endTurnAfterQueue: "moveAndSpecial",
    docs: "Move the Mecha from e4 to g2 and aim Charon at f1. In the second gas phase the BattleShip jumps from d5 to f1 before the missiles strike.",
  },
  comment: "",
  emotion: "shocked",
  completeWhen: { kind: "lost", pieces: ["q", "Q"] },
  restartWhen: { kind: "lives", own: 0 },
  beats: [
    {
      priority: 2,
      turn: 21,
      when: { kind: "scfen", re: /\|Q:w:;/ },
      say: "That ship is jumping to f1 for your base! Move your Mecha to g2 first.",
      emotion: "shocked",
    },
    {
      when: { kind: "lost", pieces: ["q", "Q"] },
      say: "Lightspeed blunder!",
      emotion: "happy",
    },
    {
      priority: 3,
      when: { kind: "lives", own: 0 },
      say: "The BattleShip landed on f1. \n\nMecha to g2 first, then fire on f1.",
      emotion: "shocked",
      action: { kind: "retryLesson", label: "Retry lesson" },
    },
    {
      when: { kind: "targeting", targetingKind: "charonMissiles" },
      say: "Aim at f1. The BattleShip jumps there before your missiles hit.",
      emotion: "scanning",
      mark: { squares: ["f1"], arrows: [{ from: "g2", to: "f1" }] },
    },
    {
      when: { kind: "scfen", re: /charonMissiles:/ },
      say: "Locked on f1, end your turn!",
      emotion: "happy",
      mark: { squares: ["f1"], arrows: [{ from: "g2", to: "f1" }] },
    },
    {
      when: { kind: "scfen", re: /Q:w:[^;]*C=e4g2/ },
      say: "Now gas the Mecha ghost.",
      emotion: "scanning",
      mark: { squares: ["f1"], gasSquares: ["g2"], arrows: [{ from: "g2", to: "f1" }] },
    },
    {
      when: { kind: "scfen", re: /tacticalJump:/ },
      say: "I doubt the opponent wants to trade their BattleShip for your Mecha... \n\nMove your Mecha to g2.",
      emotion: "thinking",
    },
    {
      mark: {
        squares: ["f1", "g2"],
        arrows: [
          { from: "e4", to: "g2" },
          { from: "g2", to: "f1" },
        ],
      },
    },
  ],
} satisfies TutorialStoryScript;
