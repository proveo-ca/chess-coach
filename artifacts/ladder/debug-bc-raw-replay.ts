// Bounded debug: call strategicAdjutant directly on the failing position and
// replay the RAW queued actions (seq included) through addScAction.
import { applyCandidate, strategicAdjutant, strategicCandidates } from "../../packages/starchess-core/src/ai/strategic/orchestrator";
import { addScAction } from "../../packages/starchess-core/src/engine/queue-action";
import { decodeNativeIntents } from "../../packages/contracts/src/native-intents";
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

const replay = (label: string, snap: unknown, actions: readonly unknown[]): boolean => {
  let staged = snap as never;
  for (const action of actions) {
    try {
      staged = addScAction({ snapshot: staged, action: action as never }).snapshot;
    } catch (raw) {
      process.stdout.write(`${label}: REJECTED — ${String(raw)}\n`);
      return false;
    }
  }
  process.stdout.write(`${label}: accepted\n`);
  return true;
};

let windowOrdinal = 0;
while (session.phase !== "terminal" && windowOrdinal < 45) {
  const opened = openGame(session);
  session = opened.session;
  if (session.phase === "terminal") break;
  const bank = structuredClone(session.bank);
  const plans: Record<"w" | "b", unknown> = { w: [], b: [] };
  for (const side of ["w", "b"] as const) {
    const result = strategicAdjutant(structuredClone(session.snapshot), {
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
    const raw = result.snapshot.queue?.actions ?? [];
    if (raw.length === 0) {
      plans[side] = [];
      continue;
    }
    const stripped = raw.map(({ seq: _seq, ...action }) => action);
    const strippedOk = replay(`w${windowOrdinal}-${side}-stripped`, structuredClone(session.snapshot), stripped);
    if (!strippedOk) {
      process.stdout.write(`raw actions: ${JSON.stringify(raw)}\n`);
      process.stdout.write(`placement: ${session.snapshot.placement}\n`);
      // Manual candidate loop with the same inputs: which candidate wins, and
      // does its own replay accept?
      const built = strategicCandidates(structuredClone(session.snapshot), {
        color: side,
        storedFor: (color: "w" | "b") => bank[color],
        bank,
        kvs: session.beliefs.kvs.perSide[side],
        ccIntel: session.beliefs.ccIntel.perSide[side],
        runnerMemory: session.beliefs.runner.perSide[side],
        attackerMemory: session.beliefs.attacker.perSide[side],
      });
      if (!built) {
        process.stdout.write("built: null\n");
      } else {
        let accepted = 0;
        for (const [index, chosen] of built.candidates.entries()) {
          const applied = applyCandidate(structuredClone(session.snapshot), chosen, built.us);
          if (applied) {
            accepted += 1;
            if (accepted <= 3) {
              const queue = (applied.snapshot as { queue?: { actions: unknown[] } }).queue?.actions ?? [];
              process.stdout.write(`candidate ${index} ACCEPTED: ${JSON.stringify(queue.map(({ seq: _s, ...a }: never) => a)).slice(0, 200)}\n`);
            }
          }
        }
        process.stdout.write(`accepted candidates: ${accepted}/${built.candidates.length}\n`);
        const matching = built.candidates.findIndex((chosen) => JSON.stringify(chosen.actions) === JSON.stringify(stripped));
        process.stdout.write(`failing plan is candidate index: ${matching}\n`);
        if (matching >= 0) {
          const direct = applyCandidate(structuredClone(session.snapshot), built.candidates[matching]!, built.us);
          process.stdout.write(`applyCandidate on the failing candidate: ${direct ? "ACCEPTED" : "REJECTED"}\n`);
          if (direct) {
            const queue = (direct.snapshot as { queue?: { actions: unknown[] } }).queue?.actions ?? [];
            process.stdout.write(`direct queue: ${JSON.stringify(queue).slice(0, 300)}\n`);
            const chosenActions = built.candidates[matching]!.actions.map((action) => JSON.stringify(action)).join(",");
            process.stdout.write(`chosen actions: ${chosenActions.slice(0, 300)}\n`);
          }
        }
      }
      process.exit(0);
    }
    plans[side] = decodeNativeIntents(JSON.stringify(stripped), side);
  }
  session = settleGame(session, plans as never).session;
  windowOrdinal += 1;
}
process.stdout.write(`no failure through window ${windowOrdinal}\n`);
