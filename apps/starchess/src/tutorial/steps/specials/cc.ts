// SPEC: _spec/apps/starchess/architecture/storybook-projection.puml, _spec/packages/starchess-core/gas-phase-vacancy.puml
import type { TutorialStoryScript } from "~/tutorial/tutorialScript";
import { and, not } from "~/tutorial/when";

const caughtMarine = { kind: "scfen", re: /^SCFEN\|(?:[^/|]+\/){6}3[PNBRQ]4\// } as const;
const missedDeploy = { kind: "scfen", re: /^SCFEN\|(?:[^/|]+\/){6}(?:[^/|]*p|3K)/ } as const;

export const cc = {
  id: "cc",
  title: "Command Center",
  board: {
    scfen: "SCFEN|r6k/8/8/8/8/3p4/8/4K3|1|33|P|G:10:11|Q:w:;b:B=stimStep:d3:d2",
    stored: 12,
    endTurnAfterQueue: "first",
    armTimer: false,
    docs: "Drag gas onto the Command Center on e1. Choose a unit and deploy on d2 to crush the Marine arriving from d3.",
  },
  comment: "Drag and drop a gas canister onto your Command Center on e1. Choose a unit, then deploy on d2 to catch the incoming Marine.",
  emotion: "watching",
  completeWhen: caughtMarine,
  restartWhen: missedDeploy,
  beats: [
    {
      when: { kind: "targeting", targetingKind: "deploy" },
      say: "Deploy on d2. The Marine steps there first, then your unit lands and crushes it.",
      mark: { squares: ["d2"], arrows: [{ from: "e1", to: "d2" }] },
    },
    {
      when: { kind: "scfen", re: /SCFEN\|[^|]+\|[^|]+\|\d2\|/ },
      say: "I'll explain attacks and King Damage later.",
      emotion: "watching",
    },
    {
      priority: 3,
      when: missedDeploy,
      say: "Use gas on the Command Center and deploy a unit on d2 to crush the Marine.",
      emotion: "shocked",
      action: { kind: "retryLesson", label: "Retry lesson" },
    },
    {
      when: caughtMarine,
      say: "Deployments land after Charon fires. If both sides deploy on the same square, both units explode.",
      emotion: "happy",
    },
    {
      when: and(
        not({ kind: "targeting", targetingKind: "deploy" }),
        not({ kind: "scfen", re: /[BF]=deploy:/ }),
      ),
      mark: { gasSquares: ["e1"] },
    },
    {
      mark: {},
    },
  ],
} satisfies TutorialStoryScript;
