// SPEC: _spec/apps/starchess/core/board/planning-projection.puml, _spec/packages/starchess-core/gas-phase-vacancy.puml
/**
 * Marine gas stack order-independence at the input layer: gas-then-move and
 * move-then-gas (real gas drop + real board clicks) must resolve the same
 * square. Start-rank marines advance 3 (classical double + gas), others 2.
 */
import { fireEvent, render } from "@solidjs/testing-library";
import type { JSX } from "solid-js";
import { describe, expect, it } from "vitest";

import { placementToMap, type Square } from "@chess-coach/starchess-core";

import { createMatchStateFromScfen } from "~/app/matchReducer";
import { createMatchStore } from "~/app/MatchStoreContext";
import { MatchStoreProvider } from "~/ports/matchStore";
import { useBoardInput } from "~/presentation/board/hooks/useBoardInput";
import { intentOverlaysFromQueue } from "~/presentation/combat/intentOverlays";
import { TurnBar } from "~/presentation/hud/components/TurnBar";
import { TurnBarSidebar } from "~/presentation/hud/components/TurnBarSidebar";
import { armPieceSpecial } from "~/presentation/specials/pieceSpecials";
import { marineGasArm } from "~/presentation/specials/arms/marineGas";
import type { MatchStore } from "~/types/match";

/** Black Command Center a8, white Command Center e1 — e-file Marine paths stay clear. */
const START_RANK = "SCFEN|k7/8/8/8/8/8/4P3/4K3|1|33|P|G:11:11|Q:w:;b:";
const NON_START = "SCFEN|k7/8/8/8/8/4P3/8/4K3|1|33|P|G:11:11|Q:w:;b:";
/** Enemy Tank on e5 — the start-rank double+gas landing square is blocked. */
const BLOCKED = "SCFEN|k7/8/8/4r3/8/8/4P3/4K3|1|33|P|G:11:11|Q:w:;b:";

const makeStore = (fen: string, viewer: "w" | "b" = "w"): MatchStore =>
  createMatchStore({ initial: { ...createMatchStateFromScfen(fen, 1), viewer } });

const finalWhiteMarine = (store: MatchStore): Square => {
  const placement = store.state().lastResolve!.next.placement;
  const map = placementToMap(placement);
  const sq = [...map.entries()].find(([, p]) => p.type === "p" && p.color === "w")?.[0];
  if (!sq) throw new Error("no white Marine after resolve");
  return sq;
};

/** Real gas-drop path: drop the canister on `square` via armPieceSpecial. */
const dropGas = (store: MatchStore, square: Square): void => {
  armPieceSpecial(
    store,
    { square, piece: "p" },
    { p: (ctx) => marineGasArm(store, store.state().liveSnapshot, ctx) },
  );
};

const BoardClickHarness = (props: {
  onReady: (api: ReturnType<typeof useBoardInput>) => void;
}): JSX.Element => {
  const input = useBoardInput();
  props.onReady(input);
  return <div data-testid="board-click-harness" />;
};

const clickPath = (store: MatchStore, from: Square, to: Square) => {
  let api: ReturnType<typeof useBoardInput> | undefined;
  render(() => (
    <MatchStoreProvider store={store}>
      <BoardClickHarness
        onReady={(input) => {
          api = input;
        }}
      />
    </MatchStoreProvider>
  ));
  expect(api).toBeDefined();
  api!.onSquareClick(from);
  api!.onSquareClick(to);
  return api!;
};

const preview = (store: MatchStore) => {
  const { placement, queue } = store.state().liveSnapshot;
  return intentOverlaysFromQueue(queue?.actions, { placement, viewer: store.view.viewerColor() });
};

describe("Marine Extra Step vacancies", () => {
  it.each(["8", "3n4"])("follows a Mecha that moves or captures on d4 (%s)", rank => {
    const store = makeStore(`SCFEN|k7/8/8/8/${rank}/4B3/4P3/4K3|23|33|P|G:33:33|Q:w:;b:`);
    clickPath(store, "e3", "d4");
    dropGas(store, "e2");
    expect(preview(store).destinations).toEqual([
      { at: "d4", color: "w", piece: "b" },
      { at: "e3", color: "w", piece: "p", via: "gas" },
    ]);
    store.dispatch({ type: "SUBMIT_TURN", reason: "end" });
    expect(store.state().lastResolve!.next.placement).toBe("k7/8/8/8/3B4/4P3/8/4K3");
  });

  it.each(["B", "F"])("chains two departing Marines in %s", timing => {
    const store = makeStore("SCFEN|k7/8/8/8/8/4P3/4P3/4K3|23|33|P|G:33:33|Q:w:;b:");
    if (timing === "F") clickPath(store, "e1", "d1");
    dropGas(store, "e3");
    dropGas(store, "e2");
    expect(preview(store).destinations.filter(d => d.via === "gas").map(d => d.at)).toEqual(["e4", "e3"]);
    store.dispatch({ type: "SUBMIT_TURN", reason: "end" });
    const { bMoves, fMoves } = store.state().lastResolve!;
    expect(timing === "B" ? bMoves : fMoves).toEqual([
      { from: "e3", to: "e4", piece: "p", color: "w" },
      { from: "e2", to: "e3", piece: "p", color: "w" },
    ]);
  });

  it.each(["row", "sidebar"])("shows the post-capture step on the %s and keeps the original order removable", layout => {
    const store = makeStore("SCFEN|k7/8/8/8/8/3pB3/4P3/4K3|23|33|P|G:33:33|Q:w:;b:");
    clickPath(store, "e2", "d3");
    dropGas(store, "e2");
    expect(store.state().liveSnapshot.queue?.actions[1]).toMatchObject({
      timing: "F", kind: "stimStep", from: "e2", to: "e3",
    });
    expect(store.state().statusText).toContain("d3→d4");
    expect(preview(store).destinations).toEqual([
      { at: "d3", piece: "p", color: "w" },
      { at: "d4", piece: "p", color: "w", via: "gas" },
    ]);
    const hud = render(() => (
      <MatchStoreProvider store={store}>
        {layout === "row" ? <TurnBar autoStart={false} /> : <TurnBarSidebar autoStart={false} />}
      </MatchStoreProvider>
    ));
    const remove = hud.getByRole("button", { name: /Remove .*d3→d4/ });
    expect(remove.textContent).toContain("d3→d4");
    fireEvent.click(remove);
    expect(store.state().liveSnapshot.queue?.actions.map(a => a.timing)).toEqual(["C"]);
    expect(store.view.specialUsed("e2")).toBe(false);
    dropGas(store, "e2");
    store.dispatch({ type: "SUBMIT_TURN", reason: "end" });
    expect(store.state().lastResolve!.fMoves).toEqual([{ from: "d3", to: "d4", piece: "p", color: "w" }]);
    expect(store.state().lastResolve!.next.placement).toBe("k7/8/8/8/3P4/4B3/8/4K3");
    hud.unmount();
  });

  it("keeps the F preview on the capture file when d4 is blocked or about to be vacated", () => {
    const store = makeStore("SCFEN|k7/8/8/8/3P4/3pB3/4P3/4K3|23|33|P|G:33:33|Q:w:;b:");
    clickPath(store, "e2", "d3");
    dropGas(store, "e2");
    expect(preview(store).destinations.map(d => d.at)).toEqual(["d3"]);
    expect(preview(store).canisters.map(d => d.at)).toEqual(["e2", "d3"]);
    dropGas(store, "d4");
    expect(preview(store).destinations.map(d => d.at)).toEqual(["d3", "d4", "d5"]);
    store.dispatch({ type: "SUBMIT_TURN", reason: "end" });
    expect(store.state().lastResolve!.next.placement).toBe("k7/8/8/3P4/3P4/4B3/8/4K3");
  });

  it("mirrors a Marine capture and Extra Step for Black", () => {
    const store = makeStore("SCFEN|4k3/4p3/3Pb3/8/8/8/8/K7|23|33|P|G:33:33|Q:w:;b:", "b");
    clickPath(store, "e7", "d6");
    dropGas(store, "e7");
    expect(store.state().statusText).toContain("d6→d5");
    expect(preview(store).destinations).toEqual([
      { at: "d6", piece: "p", color: "b" },
      { at: "d5", piece: "p", color: "b", via: "gas" },
    ]);
    store.dispatch({ type: "SUBMIT_TURN", reason: "end" });
    expect(store.state().lastResolve!.next.placement).toBe("4k3/8/4b3/3p4/8/8/8/K7");
  });

  it("shows the Extra Step from the firing square after shooting a visible Command Center", () => {
    const store = makeStore("SCFEN|8/8/8/8/8/3k4/4P3/K7|23|33|P|G:33:33|Q:w:C=e2d3;b:");
    dropGas(store, "e2");
    expect(store.state().statusText).toContain("e2→e3");
    expect(preview(store).destinations.filter(d => d.via === "gas").map(d => d.at)).toEqual(["e3"]);
    const hud = render(() => <MatchStoreProvider store={store}><TurnBar autoStart={false} /></MatchStoreProvider>);
    expect(hud.getByRole("button", { name: /Remove .*e2→e3/ })).toBeTruthy();
    hud.unmount();
  });

  it("shows the same follow-up when a Mecha aims at either a hidden Command Center or an empty square", () => {
    const plans = ["8/k7", "7k/8"].map(ranks => {
      const store = makeStore(`SCFEN|${ranks}/8/8/8/4B3/4P3/K7|23|33|P|G:33:33|Q:w:C=e3a7;b:`);
      dropGas(store, "e2");
      expect(store.state().statusText).toContain("e2→e3");
      return preview(store);
    });
    expect(plans[0]).toEqual(plans[1]);
  });

  it("does not reveal a hidden blocker or an enemy departure through the F preview", () => {
    const empty = makeStore(START_RANK);
    const fogged = makeStore(BLOCKED);
    for (const store of [empty, fogged]) {
      clickPath(store, "e2", "e4");
      dropGas(store, "e2");
    }
    expect(preview(fogged).destinations).toEqual(preview(empty).destinations);
    expect(preview(fogged).canisters).toEqual(preview(empty).canisters);

    const queued = "SCFEN|k7/8/8/8/3n4/3pB3/4P3/4K3|23|33|P|G:23:33|Q:w:C=e2d3,F=stimStep:e2:e3;b:";
    const stationary = preview(makeStore(queued));
    expect(stationary.destinations.map(d => d.at)).toEqual(["d3"]);
    expect(preview(makeStore(queued + "C=d4f5"))).toEqual(stationary);
  });
});

describe("Marine gas stack — input order independence", () => {
  it("start rank (e2): gas-move and move-gas both land e5 (3 squares)", () => {
    // Gas-then-move: drop gas (B e2→e3), then click the classical double e2→e4.
    const gasMove = makeStore(START_RANK);
    dropGas(gasMove, "e2");
    expect(gasMove.state().liveSnapshot.queue?.actions.map((a) => a.timing)).toEqual(["B"]);
    clickPath(gasMove, "e2", "e4");
    expect(gasMove.state().liveSnapshot.queue?.actions.map((a) => a.timing)).toEqual(["B", "C"]);

    // Move-then-gas: click the classical double e2→e4, then drop gas (F).
    const moveGas = makeStore(START_RANK);
    clickPath(moveGas, "e2", "e4");
    expect(moveGas.state().liveSnapshot.queue?.actions.map((a) => a.timing)).toEqual(["C"]);
    dropGas(moveGas, "e2");
    expect(moveGas.state().liveSnapshot.queue?.actions.map((a) => a.timing)).toEqual(["C", "F"]);

    for (const store of [gasMove, moveGas]) {
      store.dispatch({ type: "SUBMIT_TURN", reason: "end" });
    }
    expect(finalWhiteMarine(gasMove)).toBe("e5");
    expect(finalWhiteMarine(moveGas)).toBe("e5");
    expect(gasMove.state().lastResolve!.next.placement).toBe(
      moveGas.state().lastResolve!.next.placement,
    );
  });

  it("non-start (e3): gas-move and move-gas both land e5 (2 squares)", () => {
    const gasMove = makeStore(NON_START);
    dropGas(gasMove, "e3");
    clickPath(gasMove, "e3", "e4");

    const moveGas = makeStore(NON_START);
    clickPath(moveGas, "e3", "e4");
    dropGas(moveGas, "e3");

    for (const store of [gasMove, moveGas]) {
      store.dispatch({ type: "SUBMIT_TURN", reason: "end" });
    }
    expect(finalWhiteMarine(gasMove)).toBe("e5");
    expect(finalWhiteMarine(moveGas)).toBe("e5");
    expect(gasMove.state().lastResolve!.next.placement).toBe(
      moveGas.state().lastResolve!.next.placement,
    );
  });

  it("blocked landing square (Tank on e5): neither order captures, both fizzle", () => {
    // Gas-then-move: B e2→e3, then the double C e2→e4 — rewritten C e3→e5 is
    // blocked by the Tank, so the marine fizzles on the gas step (e3).
    const gasMove = makeStore(BLOCKED);
    dropGas(gasMove, "e2");
    clickPath(gasMove, "e2", "e4");

    // Move-then-gas: C e2→e4 lands, post-C gas F e4→e5 fizzles (e4).
    const moveGas = makeStore(BLOCKED);
    clickPath(moveGas, "e2", "e4");
    dropGas(moveGas, "e2");

    for (const store of [gasMove, moveGas]) {
      store.dispatch({ type: "SUBMIT_TURN", reason: "end" });
    }
    expect(finalWhiteMarine(gasMove)).toBe("e3");
    expect(finalWhiteMarine(moveGas)).toBe("e4");
    // Neither order captures the blocker.
    expect(gasMove.state().lastResolve!.next.placement).toContain("r");
    expect(moveGas.state().lastResolve!.next.placement).toContain("r");
  });
});
