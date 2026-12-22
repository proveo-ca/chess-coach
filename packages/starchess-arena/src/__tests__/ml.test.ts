// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml, _spec/ml-cc-tracking.puml, _spec/turn-resolution.puml
import { createHash } from "node:crypto";
import { addScAction, beginScTurn, parseScFen, seedKvsForOpening, UNIT_COST } from "@chess-coach/starchess-core";
import { describe, expect, it } from "vitest";

import { mlScript } from "../players/ml";
import { naiveScript } from "../players/naive";
import { strategicScript } from "../players/strategic";
import type { SideContext } from "../players/types";
import { runMatch } from "../run/runMatch";
import { STAR_STARTING_SCFEN } from "../seeds";

const parent = beginScTurn(parseScFen(STAR_STARTING_SCFEN)).next;
const bank = { w: 3, b: 3 };
const context: SideContext = {
  color: "b", bank, storedFor: bank.b, kvs: seedKvsForOpening(parent).perSide.b, rng: () => 0.5,
};

describe("ML arena player", () => {
  it.each([
    [0, false, "7eaffc428aee2552b5965c6edab5c8e30806c7f72357a0c46466b9adfa2266a8"],
    [0, true, "c6692e7e09457af7653ef7877e37dda992772354628d672ded2bd18924816d5a"],
    [129, false, "c238ace134e5dad8efb25557a8d31843e1428d32f77f417da379d124492c4a1b"],
    [129, true, "1949bb2be627c1ff7980ba92cee679d217def3000ab76c2b9dad410db172842d"],
  ] as const)("preserves Naive and Strategic positions and queues for seed %i, swap %s", async (seed, swap, expected) => {
    const players = swap ? { w: naiveScript(), b: strategicScript() } : { b: naiveScript(), w: strategicScript() };
    const { plies, meta } = await runMatch({ seed, players });
    expect(meta.status).toBe("finished");
    if (seed === 129 && swap) {
      expect(plies[6]!.resolve.queue).toContainEqual(expect.objectContaining({ kind: "spiderMine", color: "w", from: "d4" }));
      expect(plies[6]!.resolve.next.specialsUsed).toBeUndefined();
    }
    const payload = plies.map(ply => [ply.scfen, ply.resolve.queue]);
    expect(createHash("sha256").update(JSON.stringify(payload)).digest("hex")).toBe(expected);
  });

  it("preserves the other queue and debits the committed opponent plan", async () => {
    const sibling = addScAction({
      snapshot: parent,
      action: { kind: "classical", timing: "C", color: "w", from: "e2", to: "e3" },
    }).snapshot;
    const player = mlScript();
    const alone = await player.play(parent, context);
    const combined = await player.play(sibling, { ...context, planningParent: { snapshot: parent, bank } });
    const actions = (combined.snapshot.queue?.actions ?? []).filter(({ color }) => color === "b");
    expect(actions.map(({ seq: _seq, ...action }) => action))
      .toEqual(alone.snapshot.queue?.actions.map(({ seq: _seq, ...action }) => action));
    expect(combined.snapshot.queue?.actions.filter(({ color }) => color === "w"))
      .toEqual(sibling.queue?.actions);
    const spend = actions.reduce((sum, { kind, unit }) => sum + (kind === "deploy" && unit ? UNIT_COST[unit] : 0), 0);
    expect(combined.spendMinerals ?? 0).toBe(spend);
  });

  it("uses Strategic when the model is unavailable", async () => {
    expect(await mlScript({ model: null }).play(parent, context))
      .toEqual(await strategicScript().play(parent, context));
  });

  it("threads fresh recipient observations through deterministic arena games", async () => {
    const player = mlScript();
    const observed: string[] = [];
    const ml = {
      ...player,
      play: (...args: Parameters<typeof player.play>) => {
        const ctx = args[1];
        expect(ctx.planningParent?.snapshot.queue?.actions).toEqual([]);
        expect(ctx.observationJson).toBeDefined();
        observed.push(ctx.observationJson!);
        return player.play(...args);
      },
    };
    const options = { players: { w: strategicScript(), b: ml }, seed: 7, maxTurns: 3 };
    const first = await runMatch(options);
    const second = await runMatch(options);
    expect(first.meta.status).toBe("stall");
    expect(observed).toHaveLength(6);
    expect(observed.slice(0, 3)).toEqual(observed.slice(3));
    expect(first).toEqual(second);
  });
});
