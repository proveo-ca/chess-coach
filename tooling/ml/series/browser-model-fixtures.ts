// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml
import { createHash } from "node:crypto";
import { openGame, settleGame, type GamePlans } from "../../../packages/contracts/src/game-session";
import { openingForSeed } from "../../../packages/runtime/src/ladder/openings";
import { planKey } from "../../../packages/runtime/src/ladder/plan-key";
import { mulberry32 } from "../../../packages/starchess-core/src";
import type { ScActionInput, ScFenSnapshot } from "../../../packages/starchess-core/src/engine";
import { snapshotContext } from "./panel";

export const FROZEN_PLAN_CORPUS = {
  plansChecked: 64,
  planDigest: "81cdb11fe839202a6e27d4dcca07f489e2431e4abecf5eb17bced9365ee30f27",
} as const;

export const recordedPlanCorpus = (
  plan: (snapshot: ScFenSnapshot, context: ReturnType<typeof snapshotContext>) => readonly ScActionInput[],
) => {
  const hash = createHash("sha256");
  let plansChecked = 0;
  for (const seed of [0, 13, 37, 6245]) {
    let session = openingForSeed(seed).session;
    const rng = { w: mulberry32(seed), b: mulberry32(~seed) };
    for (let window = 0; window < 8 && session.phase !== "terminal"; window++) {
      session = openGame(session).session;
      if (session.phase === "terminal") break;
      const plans: GamePlans = { w: [], b: [] };
      for (const side of ["w", "b"] as const) {
        plans[side] = plan(session.snapshot, snapshotContext(session, side, rng[side]));
        hash.update(JSON.stringify([seed, window, side, planKey(plans[side])]) + "\n");
        plansChecked++;
      }
      session = settleGame(session, plans).session;
    }
  }
  return { plansChecked, planDigest: hash.digest("hex") };
};
