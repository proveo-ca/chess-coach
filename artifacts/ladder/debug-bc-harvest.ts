// Bounded debug: replay the seed-106 harvest window by window and dump the
// parent snapshot at the exact admission failure.
import { createHash } from "node:crypto";
import { scOutcome } from "../../packages/starchess-core/src/index";
import { addScAction } from "../../packages/starchess-core/src/engine/queue-action";
import { decodeNativeIntents } from "../../packages/contracts/src/native-intents";
import { openGame, settleGame } from "../../packages/contracts/src/game-session";
import { strategicDriver } from "../../packages/runtime/src/ladder/strategic-script";
import { validatePlanAgainstParent } from "../../packages/runtime/src/ladder/drivers";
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

const ccCount = (placement: string, color: "w" | "b"): number => placement.split("").filter((c) => c.toLowerCase() === "k" && (color === "w" ? c === "K" : c === "k")).length;

let windowOrdinal = 0;
while (session.phase !== "terminal" && windowOrdinal < 45) {
  const opened = openGame(session);
  session = opened.session;
  if (session.phase === "terminal") break;
  const bank = structuredClone(session.bank);
  const plans: { w: never[]; b: never[] } | { w: never[]; b: never[] } = { w: [], b: [] } as never;
  const planMap: Record<"w" | "b", unknown> = { w: null, b: null };
  for (const side of ["w", "b"] as const) {
    const result = await strategicDriver.plan(structuredClone(session.snapshot), {
      side,
      storedFor: bank[side],
      bank,
      kvs: session.beliefs.kvs.perSide[side],
      ccIntel: session.beliefs.ccIntel.perSide[side],
      runnerMemory: session.beliefs.runner.perSide[side],
      attackerMemory: session.beliefs.attacker.perSide[side],
      movetimeMs: 0,
      rng: makeRng(side),
    });
    try {
      validatePlanAgainstParent(session.snapshot, side, bank, result.actions);
      planMap[side] = validatePlanAgainstParent(session.snapshot, side, bank, result.actions).actions;
    } catch (error) {
      process.stdout.write(`FAIL seed=${seedIndex} window=${windowOrdinal} side=${side}: ${String(error)}\n`);
      // Replay directly through the engine to surface the true message.
      const normalized = decodeNativeIntents(JSON.stringify(result.actions), side);
      let staged = structuredClone(session.snapshot);
      for (const action of normalized) {
        try {
          staged = addScAction({ snapshot: staged, action }).snapshot;
        } catch (raw) {
          process.stdout.write(`engine says: ${String(raw)}\n`);
          process.stdout.write(`placement: ${session.snapshot.placement}\n`);
          process.stdout.write(`plan: ${JSON.stringify(result.actions)}\n`);
          process.exit(0);
        }
      }
      process.stdout.write(`direct replay PASSED (harness-only failure!)\n`);
      process.exit(0);
    }
  }
  const settled = settleGame(session, { w: planMap.w as never, b: planMap.b as never });
  session = settled.session;
  windowOrdinal += 1;
}
process.stdout.write(`no failure through window ${windowOrdinal} (phase=${session.phase})\n`);
