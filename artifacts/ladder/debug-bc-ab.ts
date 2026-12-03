// Bounded A/B: on ONE snapshot clone, replay the failing pair manually vs
// through applyCandidate — in BOTH orders — to expose order/state dependence.
import { applyCandidate, strategicCandidates } from "../../packages/starchess-core/src/ai/strategic/orchestrator";
import { addScAction } from "../../packages/starchess-core/src/engine/queue-action";
import { openGame, settleGame } from "../../packages/contracts/src/game-session";
import { openingForSeed } from "../../packages/runtime/src/ladder/openings";
import { deriveLadderStream } from "../../packages/runtime/src/ladder/rng";
import { drawStream } from "../../packages/runtime/src/rng";

const seedIndex = 106;
let session = openingForSeed(seedIndex).session;
const gameId = `bc-train:${seedIndex}:0`;
const streamState = { w: deriveLadderStream(gameId, "w", "strategic"), b: deriveLadderStream(gameId, "b", "strategic") };
const makeRng = (side: "w" | "b") => () => {
  const draw = drawStream(streamState[side]);
  streamState[side] = draw.after;
  return draw.uniform;
};

const failing = [
  { timing: "B", kind: "deploy", color: "b", from: "e8", to: "f7", unit: "b" },
  { timing: "C", kind: "classical", color: "b", from: "f7", to: "f5" },
] as const;

const manual = (snap: unknown, label: string): void => {
  let staged = snap as never;
  for (const action of failing) {
    try {
      staged = addScAction({ snapshot: staged, action: action as never }).snapshot;
    } catch (raw) {
      process.stdout.write(`${label}: REJECTED — ${String(raw).slice(0, 140)}\n`);
      return;
    }
  }
  process.stdout.write(`${label}: accepted\n`);
};

let windowOrdinal = 0;
while (session.phase !== "terminal" && windowOrdinal < 45) {
  const opened = openGame(session);
  session = opened.session;
  if (session.phase === "terminal") break;
  const bank = structuredClone(session.bank);
  const plans: Record<"w" | "b", unknown> = { w: [], b: [] };
  for (const side of ["w", "b"] as const) {
    if (windowOrdinal === 9 && side === "b") {
      const parent = structuredClone(session.snapshot);
      process.stdout.write(`snapshot phase=${(parent as { phase: string }).phase} queue=${JSON.stringify((parent as { queue?: unknown }).queue)}\n`);
      manual(structuredClone(session.snapshot), "A: manual FIRST (fresh process state)");
      const applied = applyCandidate(structuredClone(session.snapshot), { actions: [...failing] as never, score: 1 } as never, "b");
      process.stdout.write(`B: applyCandidate next: ${applied ? "ACCEPTED" : "REJECTED"}\n`);
      manual(structuredClone(session.snapshot), "C: manual AFTER applyCandidate");
      // And the candidate object form the orchestrator actually uses:
      const built = strategicCandidates(structuredClone(session.snapshot), {
        color: "b",
        storedFor: (color: "w" | "b") => bank[color],
        bank,
        kvs: session.beliefs.kvs.perSide[side],
        ccIntel: session.beliefs.ccIntel.perSide[side],
        runnerMemory: session.beliefs.runner.perSide[side],
        attackerMemory: session.beliefs.attacker.perSide[side],
      });
      void built;
      manual(structuredClone(session.snapshot), "D: manual AFTER strategicCandidates");
      process.exit(0);
    }
    const result = (await import("../../packages/starchess-core/src/ai/strategic/orchestrator")).strategicAdjutant(structuredClone(session.snapshot), {
      color: side,
      storedFor: (color: "w" | "b") => bank[color],
      bank,
      kvs: session.beliefs.kvs.perSide[side],
      ccIntel: session.beliefs.ccIntel.perSide[side],
      runnerMemory: session.beliefs.runner.perSide[side],
      attackerMemory: session.beliefs.attacker.perSide[side],
      movetimeMs: 0,
      rng: makeRng(side),
    }) as { snapshot: { queue?: { actions: readonly Record<string, unknown>[] } } };
    plans[side] = (result.snapshot.queue?.actions ?? []).map(({ seq: _seq, ...action }) => action);
  }
  session = settleGame(session, plans as never).session;
  windowOrdinal += 1;
}
