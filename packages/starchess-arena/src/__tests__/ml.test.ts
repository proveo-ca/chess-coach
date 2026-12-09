// SPEC: _spec/apps/starchess/architecture/ml-adjutant.puml
import { addScAction, beginScTurn, parseScFen, seedKvsForOpening, UNIT_COST } from "@chess-coach/starchess-core";
import { describe, expect, it } from "vitest";

import { mlScript } from "../players/ml";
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
