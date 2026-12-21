// SPEC: _spec/apps/starchess/menu-flow.puml, _spec/apps/starchess/screens.puml, _spec/apps/starchess/deployment.puml, _spec/apps/starchess/architecture/screen-entities.puml, _spec/_plans/forfeit-as-loss.puml, _spec/_plans/starchess-achievements.puml, _spec/apps/starchess/architecture/reactivity/app-screens.md, _spec/apps/starchess/architecture/ml-adjutant.puml
/**
 * Single-player match — `/starchess/single?map=&team=` (+ optional `scfen=`).
 * Adjutant script always plays the opposite of `team` (White or Black).
 * Persists SCFEN + playerColor to localStorage for refresh resume.
 * On gameOver: save match history, show VICTORY/DEFEAT modal
 * (Another Game = rematch same map/team · Replay = `/review/:id`).
 */
import { useNavigate, useSearchParams } from "@solidjs/router";
import {
  adjutant,
  seedCcIntelForOpening,
  seedKvsForOpening,
  seedAttackerMemory,
  seedRunnerMemory,
  strategicAdjutant,
  updateAttackersForSnap,
  updateCcIntelForSnap,
  updateKvsForSnap,
  updateRunnersForSnap,
  witnessFromEndTurn,
} from "@chess-coach/starchess-core";
import type {
  AttackerMemoryState,
  CcIntelState,
  KvsState,
  RunnerMemoryState,
  ScFenSnapshot,
} from "@chess-coach/starchess-core";
import type { StarChessColor } from "@chess-coach/starchess-core";
import { Show, batch, createEffect, createSignal, onCleanup, untrack, type Component } from "solid-js";

import { browserLocation, readScfenQuery } from "~/adapters/browser";
import {
  ensureAchievementLive,
  finalizeAchievementLive,
  noteSettledPlies,
  achievementCursor,
  resetAchievementLive,
  achievementBubbles,
} from "~/achievements/achievementLive";
import { foldPlyFromResolve } from "~/achievements/analysis";
import { achievementOpponent } from "~/achievements/opponentTier";
import { createMatchStore } from "~/app/MatchStoreContext";
import { AchievementBubblesProvider } from "~/presentation/board/achievementBubbles";
import { MatchStoreProvider, useMatchStore } from "~/ports/matchStore";
import { createMatchStateFromScfen } from "~/app/matchReducer";
import { BaseScreen } from "~/app/BaseScreen.tsx";
import { MatchResultModal } from "~/components/features/MatchResultModal";
import { NewAchievementsModal } from "~/components/features/NewAchievementsModal";
// SPEC: _spec/ml-blind-trial.puml
import { FROZEN_MODEL_ID } from "@chess-coach/starchess-ml";
import { createMlOpponent } from "~/ml/opponent";
import { beginTrial, canResumeTrial } from "~/ml/trial";
import { restoreMlSessionHistory } from "~/ml/sessionHistory";
import { noteAchievementUnlocks, unlockedLevel } from "~/store/achievementStore";
import { LiveMatchShell } from "~/screens/LiveMatchShell";
import { STAR_STARTING_SCFEN } from "~/app/seeds";
import {
  addMatchRecord,
  makeMatchId,
  recordFromMatchState,
  resultForPlayer,
} from "~/store/matchHistoryStore";
import {
  clearMatchSession,
  loadMatchSession,
  matchSessionFromState,
  saveMatchSession,
} from "~/store/matchSessionStore";
import { playerName } from "~/store/settingsStore";
import type { BoardVariant } from "~/types/board";
import type { AchievementBubble } from "~/types/achievements";
import type { MatchPlanningWindow } from "~/types/match";
import type { OpponentPlanCounts, SavedMlSessionHistory } from "~/types/mlOpponent";
import type { StarChessMatchResult } from "~/types/review";
import { isAdjutantKind, type AdjutantKind } from "~/types/newGame";
import { liveAdjutantMatchTitle } from "~/utils/matchTitle";

const MAPS: readonly BoardVariant[] = ["eclipse", "butter", "vermeer"];

const asOne = (raw: string | string[] | undefined): string | undefined =>
  Array.isArray(raw) ? raw[0] : raw;

const parseMap = (raw: string | string[] | undefined): BoardVariant => {
  const v = asOne(raw);
  return MAPS.includes(v as BoardVariant) ? (v as BoardVariant) : "eclipse";
};

const parseTeam = (raw: string | string[] | undefined): StarChessColor =>
  asOne(raw) === "b" ? "b" : "w";


type MatchBootstrap = {
  matchId: string;
  startedAt: string;
  scfen: string;
  storedW: number;
  storedB: number;
  planningWindow?: MatchPlanningWindow;
  opponentPlanCounts?: OpponentPlanCounts;
  opponentPlanTurn?: number;
  mlHistory?: SavedMlSessionHistory;
};

/** Resolve opening SCFEN + ids once per LiveMatchSession mount. */
const bootstrapMatch = (
  map: BoardVariant,
  team: StarChessColor,
  opponent: AdjutantKind,
  opts: { rematch: boolean },
): MatchBootstrap => {
  if (opts.rematch) {
    return {
      matchId: makeMatchId(),
      startedAt: new Date().toISOString(),
      scfen: STAR_STARTING_SCFEN,
      storedW: 3,
      storedB: 3,
      ...(opponent === "ml" ? { opponentPlanCounts: { ml: 0, strategic: 0 } } : {}),
    };
  }

  // Route separation: /single owns ?scfen= (singular) — /review owns ?game=/?scfens=.
  const queryScfen = readScfenQuery(browserLocation.search());
  const session = loadMatchSession();
  // A session for a different script is a different game — never resume it
  // onto the wrong opponent. Blobs predating the field resume as naive.
  const resume =
    !queryScfen &&
    session &&
    session.map === map &&
    session.playerColor === team &&
    (session.opponent ?? "naive") === opponent
      ? session
      : null;

  return {
    matchId: resume?.id ?? makeMatchId(),
    startedAt: resume?.startedAt ?? new Date().toISOString(),
    scfen: queryScfen ?? resume?.scfen ?? STAR_STARTING_SCFEN,
    storedW: resume?.economies.w.stored ?? 3,
    storedB: resume?.economies.b.stored ?? 3,
    planningWindow: resume?.planningWindow,
    opponentPlanCounts: resume ? resume.opponentPlanCounts : opponent === "ml" ? { ml: 0, strategic: 0 } : undefined,
    opponentPlanTurn: resume?.opponentPlanTurn,
    mlHistory: resume?.mlHistory,
  };
};

const MatchInner: Component<{
  boardVariant: BoardVariant;
  team: StarChessColor;
  opponent: AdjutantKind;
  matchId: string;
  startedAt: string;
  mlOpponent?: ReturnType<typeof createMlOpponent>;
  onExitToMenu: () => void;
  onMatchFinished: (id: string, result: StarChessMatchResult, earned: readonly AchievementBubble[]) => void;
}> = (props) => {
  const store = useMatchStore();
  const opponentColor = (): StarChessColor => (props.team === "w" ? "b" : "w");
  let historySaved = false;

  // Cross-ply strategic state, folded once per turn (core owns the folds — the
  // arena threads the same four).
  let ccIntel: CcIntelState = seedCcIntelForOpening();
  let kvs: KvsState | null = null;
  let runnerMemory: RunnerMemoryState = seedRunnerMemory();
  let attackerMemory: AttackerMemoryState = seedAttackerMemory();
  let foldedTurn = -1;
  let foldedResolves = 0;

  const foldTracking = (snap: ScFenSnapshot) => {
    if (!kvs) kvs = seedKvsForOpening(snap);
    if (snap.turn === foldedTurn) return;
    foldedTurn = snap.turn;
    ccIntel = updateCcIntelForSnap(ccIntel, snap);
  };

  /**
   * The folds that read the resolve's own account of a ply — a marine that
   * only flew through our vision, a shot fired from the dark, and the kills
   * the kvs account may honestly count — run off `settledResolves`, which the
   * reducer appends to exactly once per settled ply (turn-open chip plies
   * included). A cursor drains it so a re-render can never fold the same ply
   * twice, and the arena folds at the same two points.
   *
   * Declared *before* `<BaseScreen>` so it is created first and therefore runs
   * before the effect that asks the Adjutant to plan: a fold that landed after
   * would leave the opponent planning one ply behind its own memory. Keep it
   * here if this component is ever reorganised.
   */
  createEffect(() => {
    const settled = store.shell().settledResolves;
    if (settled.length <= foldedResolves) return;
    if (props.opponent !== "strategic") {
      // Nothing reads these memories under the naive script; skip the work
      // rather than folding two vision passes per side per ply for no one.
      foldedResolves = settled.length;
      return;
    }
    for (const esr of settled.slice(foldedResolves)) {
      const witness = witnessFromEndTurn(esr);
      // kvs folds here — where the resolve's own account of the ply exists —
      // so `captured` counts witnessed kills only, the same discipline as the
      // arena and the ladder runner.
      if (!kvs) kvs = seedKvsForOpening(esr.next);
      kvs = updateKvsForSnap(kvs, esr.next, witness);
      runnerMemory = updateRunnersForSnap(runnerMemory, esr.next, witness);
      attackerMemory = updateAttackersForSnap(attackerMemory, esr.next, witness);
    }
    foldedResolves = settled.length;
  });

  // Keep SCFEN + playerColor warm in localStorage while this match is live.
  createEffect(() => {
    const shell = store.shell();
    void shell.liveSnapshot;
    void shell.economies;
    void shell.playerColor;
    void shell.opponentPlanCounts;
    void shell.opponentPlanTurn;
    if (shell.phase === "gameOver") return;
    saveMatchSession(
      matchSessionFromState(untrack(store.state), props.boardVariant, {
        id: props.matchId,
        startedAt: props.startedAt,
        opponent: props.opponent,
      }),
    );
  });

  // Terminal → persist DualNav package, then offer rematch / replay.
  // Achievement folds run first (declared above) so game end only finalizes.
  createEffect(() => {
    const shell = store.shell();
    const opening = shell.settledSnapshots[0];
    if (!opening) return;
    ensureAchievementLive(props.matchId, props.team, opening);
    const settled = shell.settledResolves;
    const cursor = achievementCursor();
    if (settled.length <= cursor) return;
    noteSettledPlies(
      settled.slice(cursor).map((esr, offset) =>
        foldPlyFromResolve(esr, shell.settledSnapshots[cursor + offset]?.placement),
      ),
    );
  });

  // Terminal → persist DualNav package, then offer rematch / replay.
  createEffect(() => {
    if (store.shell().phase !== "gameOver" || historySaved) return;
    const s = untrack(store.state);
    const result = resultForPlayer(s);
    const record = recordFromMatchState(s, {
      id: props.matchId,
      startedAt: props.startedAt,
      map: props.boardVariant,
      playerName: playerName(),
      opponent: props.opponent,
    });
    if (!record || !result) return;
    historySaved = true;
    const earned = finalizeAchievementLive(result, achievementOpponent(record));
    addMatchRecord(record);
    props.mlOpponent?.finishTrial?.(result);
    clearMatchSession();
    props.onMatchFinished(props.matchId, result, earned);
  });

  onCleanup(() => {
    clearMatchSession();
    resetAchievementLive();
  });

  return (
    <AchievementBubblesProvider value={achievementBubbles}>
      <BaseScreen
        boardVariant={props.boardVariant}
        starChessMode
        turnChrome="sidebar"
        matchTitle={liveAdjutantMatchTitle(props.opponent)}
        onExitToMenu={props.onExitToMenu}
        opponentPlan={props.mlOpponent?.lastSource()}
        opponentReady={props.mlOpponent?.ready()}
        autoQueueOpponent={props.opponent === "ml" ? undefined : (snap) => {
          const color = opponentColor();
          const storedFor = (c: StarChessColor) => store.shell().economies[c].stored;
          if (props.opponent !== "strategic") return adjutant(snap, { color, storedFor });
          foldTracking(snap);
          return strategicAdjutant(snap, {
            color,
            storedFor,
            kvs: kvs?.perSide[color],
            ccIntel: ccIntel.perSide[color],
            runnerMemory: runnerMemory.perSide[color],
            attackerMemory: attackerMemory.perSide[color],
          });
        }}
      />
    </AchievementBubblesProvider>
  );
};

/** One live match instance — remount via `epoch` for Another Game. */
const LiveMatchSession: Component<{
  epoch: number;
  map: BoardVariant;
  team: StarChessColor;
  opponent: AdjutantKind;
  onExitToMenu: () => void;
  onMatchFinished: (id: string, result: StarChessMatchResult, earned: readonly AchievementBubble[]) => void;
}> = (props) => {
  const boot = bootstrapMatch(props.map, props.team, props.opponent, {
    rematch: props.epoch > 0,
  });
  const seeded = createMatchStateFromScfen(boot.scfen, boot.storedW, props.opponent === "ml");
  const restoredHistory = props.opponent === "ml" ? restoreMlSessionHistory(boot.mlHistory) : undefined;
  // Prefer SCFEN `B:` when present; else session / opening seed.
  const economies = {
    w: {
      stored: seeded.liveSnapshot.stored?.w ?? boot.storedW,
      deployed: seeded.economies.w.deployed,
    },
    b: {
      stored: seeded.liveSnapshot.stored?.b ?? boot.storedB,
      deployed: seeded.economies.b.deployed,
    },
  };
  const liveSnapshot = {
    ...seeded.liveSnapshot,
    stored: { w: economies.w.stored, b: economies.b.stored },
  };
  const assignment = () => {
    const trialId = import.meta.env.VITE_STARC_TRIAL_ID;
    const diagnostic = import.meta.env.MODE === "trial-qa";
    if (!trialId || (!diagnostic && (import.meta.env.MODE !== "trial" || navigator.webdriver)) ||
        readScfenQuery(browserLocation.search())) return;
    if (boot.scfen !== STAR_STARTING_SCFEN && !canResumeTrial(boot.matchId, FROZEN_MODEL_ID, trialId, diagnostic)) return;
    return beginTrial(boot.matchId, FROZEN_MODEL_ID, trialId, diagnostic);
  };
  const mlOpponent = props.opponent === "ml" ? createMlOpponent({
    trial: import.meta.env.DEV ? assignment() : undefined,
    matchId: boot.matchId,
    side: props.team === "w" ? "b" : "w",
  }) : undefined;
  const store = createMatchStore({
    turnBonuses: true,
    planningOpponent: mlOpponent,
    initial: {
      ...seeded,
      viewer: props.team,
      playerColor: props.team,
      liveSnapshot,
      settledSnapshots: [liveSnapshot, ...seeded.settledSnapshots.slice(1)],
      ...restoredHistory,
      economies,
      ...boot.planningWindow,
      opponentPlanCounts: boot.opponentPlanCounts,
      opponentPlanTurn: boot.opponentPlanTurn,
    },
  });

  return (
    <MatchStoreProvider store={store}>
      <MatchInner
        boardVariant={props.map}
        team={props.team}
        opponent={props.opponent}
        matchId={boot.matchId}
        startedAt={boot.startedAt}
        mlOpponent={mlOpponent}
        onExitToMenu={props.onExitToMenu}
        onMatchFinished={props.onMatchFinished}
      />
    </MatchStoreProvider>
  );
};

export const SingleScreen: Component = () => {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [matchEpoch, setMatchEpoch] = createSignal(0);
  const [resultOpen, setResultOpen] = createSignal(false);
  const [earnedOpen, setEarnedOpen] = createSignal(false);
  const [earned, setEarned] = createSignal<AchievementBubble[]>([]);
  const [newShortIds, setNewShortIds] = createSignal<ReadonlySet<string>>(new Set());
  const [result, setResult] = createSignal<StarChessMatchResult | null>(null);
  const [finishedId, setFinishedId] = createSignal<string | null>(null);

  const map = () => parseMap(params.map);
  const team = () => parseTeam(params.team);
  // URL wins; a bare /single with a live session resumes on its script.
  const opponent = (): AdjutantKind => {
    const fromUrl = asOne(params.opponent);
    if (isAdjutantKind(fromUrl)) return fromUrl;
    return loadMatchSession()?.opponent ?? "naive";
  };

  const exitToMenu = () => {
    clearMatchSession();
    navigate("/");
  };

  const onMatchFinished = (
    id: string,
    matchResult: StarChessMatchResult,
    fresh: readonly AchievementBubble[],
  ) => {
    setFinishedId(id);
    setResult(matchResult);
    // SPEC: _spec/_plans/starchess-achievements.puml
    const NO_CAREER = { beat: 0, beat50: 0 };
    setNewShortIds(
      new Set(
        fresh
          .filter((item) => item.level > unlockedLevel(item.shortId, NO_CAREER))
          .map((item) => item.shortId),
      ),
    );
    noteAchievementUnlocks(id, fresh);
    if (fresh.length > 0) {
      setEarned([...fresh]);
      setEarnedOpen(true);
      return;
    }
    setResultOpen(true);
  };

  const onAnotherGame = () => batch(() => {
    setResultOpen(false);
    setEarnedOpen(false);
    setEarned([]);
    setResult(null);
    setFinishedId(null);
    clearMatchSession();
    // Drop one-shot scfen= so rematch uses the opening seed.
    const q = new URLSearchParams();
    q.set("map", map());
    q.set("team", team());
    q.set("opponent", opponent());
    navigate(`/single?${q.toString()}`, { replace: true });
    setMatchEpoch((n) => n + 1);
  });

  const onReplay = () => {
    const id = finishedId();
    if (!id) return;
    batch(() => {
      setResultOpen(false);
      setEarnedOpen(false);
      navigate(`/review/${id}`, { replace: true });
    });
  };

  return (
    <LiveMatchShell world={map()} testId="starchess-app">
      <Show when={`${map()}-${team()}-${opponent()}-${matchEpoch()}`} keyed>
        {(key) => {
          const epoch = Number(key.slice(key.lastIndexOf("-") + 1));
          return (
            <LiveMatchSession
              epoch={epoch}
              map={map()}
              team={team()}
              opponent={opponent()}
              onExitToMenu={exitToMenu}
              onMatchFinished={onMatchFinished}
            />
          );
        }}
      </Show>
      <NewAchievementsModal
        open={earnedOpen()}
        earned={earned()}
        newShortIds={newShortIds()}
        onContinue={() => {
          setEarnedOpen(false);
          setResultOpen(true);
        }}
      />
      <MatchResultModal
        open={resultOpen()}
        result={result()}
        onAnotherGame={onAnotherGame}
        onReplay={onReplay}
      />
    </LiveMatchShell>
  );
};
