// SPEC: _spec/apps/starchess/deployment.puml, _spec/apps/starchess/menu-flow.puml, _spec/apps/starchess/screens.puml, _spec/apps/starchess/architecture/screen-entities.puml, _spec/apps/starchess/replay-import.puml, _spec/_plans/game-export-localstorage.puml, _spec/_plans/starchess-achievements.puml, _spec/apps/starchess/architecture/reactivity/app-screens.md, _spec/apps/starchess/architecture/ml-adjutant.puml, _spec/ml-live-evaluation.puml
/**
 * Match history list + DualNav replay — `/review` and `/review/:id`.
 * List chrome mirrors Coach Review: Playing as + date (no First move, no title).
 * Dynamic band: a MobileBanner owns Back + compact filters instead.
 * Arena library: file import + server list (GET /starchess/arena/games) with
 * async loading/error/unreachable states; ?game= / ?scfens= deep-links.
 */
import { A, useNavigate, useParams } from "@solidjs/router";
import { parseScFen } from "@chess-coach/starchess-core";
import { FROZEN_MODEL_ID } from "@chess-coach/starchess-ml";
import { trialReport } from "~/ml/trial";
import {
  For,
  Show,
  batch,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
  type Component,
} from "solid-js";

import { AchievementsModal } from "~/components/features/AchievementsModal";
import { achievementOpponent } from "~/achievements/opponentTier";
import { MatchHistoryFilters } from "@chess-coach/ui-web/atoms/MatchHistoryFilters";
import { StarChessMobileBanner as MobileBanner } from "@chess-coach/ui-web/atoms/StarChessMobileBanner";
import { StarChessMobileSubBanner as MobileSubBanner } from "@chess-coach/ui-web/atoms/StarChessMobileSubBanner";
import { Screen } from "@chess-coach/ui-web/primitives/Screen";
import { ScreenBackNav } from "~/components/primitives/ScreenBackNav";
import { ReviewDemoScreen } from "~/demos/ReviewDemoScreen";
import { useMatchHistoryFilters } from "~/hooks/useMatchHistoryFilters";
import { LiveMatchShell } from "~/screens/LiveMatchShell";
import styles from "~/screens/ReviewScreen.module.css";
import {
  addArenaRecord,
  addMatchRecord,
  getMatchById,
  historyFromRecord,
  matchHistory,
} from "~/store/matchHistoryStore";
import type { StarChessGameRecord } from "~/types/review";
import { clampPlayerName } from "~/utils/playerName";
import {
  adjutantKindLabel,
  formatMatchLabel,
  formatMatchResultTitle,
  formatScriptLabel,
} from "~/utils/matchTitle";
import { readReviewImport } from "~/adapters/browser";
import {
  arenaBaseUrl,
  decodeScfensParam,
  fetchArenaList,
  fetchArenaRecord,
  parseArenaFileText,
} from "~/app/arenaImport";
import {
  buildHistoryExport,
  downloadHistoryExport,
  extractExportedGames,
} from "~/app/historyExport";
import type { ArenaListItem } from "~/types/arena";

const ARENA_FETCH_TIMEOUT_MS = 5_000;

const arenaDeadline = (owner: AbortSignal): AbortSignal => {
  const fetchAbort = new AbortController();
  const stop = () => fetchAbort.abort();
  if (owner.aborted) stop();
  owner.addEventListener("abort", stop, { once: true });
  AbortSignal.timeout(ARENA_FETCH_TIMEOUT_MS).addEventListener("abort", stop, { once: true });
  return fetchAbort.signal;
};

const formatDate = (iso: string): string => {
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  } catch {
    return "";
  }
};

const resultLabel = (r: StarChessGameRecord["result"]): string =>
  r.charAt(0).toUpperCase() + r.slice(1);

const turnCountLabel = (turns: number): string => `${turns} ${turns === 1 ? "turn" : "turns"}`;

const strategicFallbackLabel = (game: StarChessGameRecord): string | undefined => {
  const fallbackTurns = game.opponentPlanCounts?.strategic ?? 0;
  return fallbackTurns > 0 ? `Strategic fallback on ${turnCountLabel(fallbackTurns)}` : undefined;
};

const savedTurnCountLabel = (game: StarChessGameRecord): string | undefined => {
  const final = game.scfens.at(-1);
  if (!final) return;
  try {
    return turnCountLabel(parseScFen(final, { repairGas: true }).turn);
  } catch {
    return;
  }
};

const MatchList: Component<{
  games: StarChessGameRecord[];
  activeId?: string;
  trialOpponents?: ReadonlyMap<string, string>;
}> = (props) => (
  <div
    class={styles.list}
    role="list"
    aria-label="Saved matches"
    data-testid="starchess-review-list"
  >
    <Show
      when={props.games.length > 0}
      fallback={
        <p class={styles.empty}>No games match the filters.</p>
      }
    >
      <For each={props.games}>
        {(g) => (
          <A
            href={`/review/${g.id}`}
            class={styles.tile}
            classList={{ [styles["tile--active"]]: props.activeId === g.id }}
            data-match-id={g.id}
            role="listitem"
          >
            <div class={styles.tileHeader}>
              <span class={styles.result} data-result={g.result}>
                {resultLabel(g.result)}
              </span>
              <span class={styles.date}>
                {[formatDate(g.endedAt), savedTurnCountLabel(g)].filter(Boolean).join(" · ")}
              </span>
            </div>
            <div
              class={`${styles.meta} ${styles.metaClamp}`}
              title={
                g.arenaPlayers
                  ? `${formatScriptLabel(g.arenaPlayers.w)} (Blue) vs ${formatScriptLabel(g.arenaPlayers.b)} (Red) · ${g.map.charAt(0).toUpperCase() + g.map.slice(1)}`
                  : undefined
              }
            >
              <Show
                when={g.arenaPlayers}
                fallback={`You (${g.playerColor === "w" ? "Blue" : "Red"}) · ${g.opponent ? adjutantKindLabel(g.opponent) : "Adjutant"} · ${g.map.charAt(0).toUpperCase() + g.map.slice(1)}`}
              >
                {(players) =>
                  `${formatScriptLabel(players().w)} (Blue) vs ${formatScriptLabel(players().b)} (Red) · ${g.map.charAt(0).toUpperCase() + g.map.slice(1)}`
                }
              </Show>
            </div>
            <Show when={g.playerName}>
              <div class={styles.name}>{clampPlayerName(g.playerName)}</div>
            </Show>
            <Show when={g.opponent === "ml" && !g.arenaPlayers && props.trialOpponents?.get(g.id)}>
              {(label) => <div class={styles.meta}>{label()}</div>}
            </Show>
            <Show when={strategicFallbackLabel(g)}>
              {(label) => <div class={styles.meta}>{label()}</div>}
            </Show>
          </A>
        )}
      </For>
    </Show>
  </div>
);

type ArenaLibraryState =
  | { phase: "idle" }
  | { phase: "loading" }
  | { phase: "ready"; games: ArenaListItem[] }
  | { phase: "error"; message: string }
  | { phase: "unreachable" };

const ArenaLibrary: Component = () => {
  const navigate = useNavigate();
  const [libraryState, setLibraryState] = createSignal<ArenaLibraryState>({
    phase: "idle",
  });
  const [importMessage, setImportMessage] = createSignal<string | null>(null);
  const [importError, setImportError] = createSignal<string | null>(null);
  const [dragOver, setDragOver] = createSignal(false);
  const [galleryOpen, setGalleryOpen] = createSignal(false);
  const historyCount = createMemo(() => matchHistory().length);

  const handleExport = () => {
    const games = matchHistory();
    if (games.length === 0) return;
    try {
      downloadHistoryExport(buildHistoryExport(games));
      batch(() => {
        setImportError(null);
        setImportMessage(
          `Exported ${games.length} game${games.length === 1 ? "" : "s"}`,
        );
      });
    } catch (e) {
      batch(() => {
        setImportMessage(null);
        setImportError(e instanceof Error ? e.message : "Export failed");
      });
    }
  };

  const owner = new AbortController();
  onCleanup(() => owner.abort());

  const loadArenaList = async () => {
    setLibraryState({ phase: "loading" });
    try {
      const base = arenaBaseUrl();
      const result = await fetchArenaList(base, arenaDeadline(owner.signal));
      if (result.ok) {
        if (result.games.length === 0) {
          setLibraryState({ phase: "ready", games: [] });
        } else {
          setLibraryState({ phase: "ready", games: result.games });
        }
      } else {
        // Hide server list but keep file import alive — unreachable is not an error chrome.
        setLibraryState({ phase: "unreachable" });
      }
    } catch {
      setLibraryState({ phase: "unreachable" });
    }
  };

  onMount(() => {
    void loadArenaList();
  });

  const handleFileTexts = (texts: string[], fileName?: string) => {
    // Support single JSON and JSONL (one record per line) — arena CLI writes .jsonl
    const allTexts: string[] = [];
    for (const t of texts) {
      const trimmed = t.trim();
      if (!trimmed) continue;
      // If file contains newlines and each line is JSON, split
      if (trimmed.includes("\n") && trimmed.split("\n").every((l) => l.trim().startsWith("{"))) {
        for (const line of trimmed.split("\n")) {
          const ll = line.trim();
          if (ll) allTexts.push(ll);
        }
      } else {
        allTexts.push(trimmed);
      }
    }
    const imported: string[] = [];
    let lastError: string | null = null;
    const addExported = (item: unknown): boolean => {
      const games = extractExportedGames(item);
      if (!games) return false;
      for (const g of games) {
        addMatchRecord(g);
        imported.push(g.id);
      }
      return true;
    };
    for (const txt of allTexts) {
      // Also support a JSON array of records
      let parsed: unknown;
      try {
        parsed = JSON.parse(txt);
      } catch (e) {
        lastError = e instanceof Error ? e.message : "Invalid JSON";
        continue;
      }
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const v = parseArenaFileText(JSON.stringify(item));
          if (v.ok) {
            const adapted = addArenaRecord(v.record);
            imported.push(adapted.id);
          } else if (!addExported(item)) {
            lastError = v.error;
          }
        }
      } else if (addExported(parsed)) {
        continue;
      } else {
        const v = parseArenaFileText(txt);
        if (v.ok) {
          const adapted = addArenaRecord(v.record);
          imported.push(adapted.id);
        } else {
          lastError = v.error;
        }
      }
    }
    batch(() => {
      if (imported.length === 0) {
        setImportError(lastError ?? "No valid records found");
        setImportMessage(null);
        return;
      }
      setImportError(null);
      setImportMessage(
        imported.length === 1
          ? `Imported ${fileName ?? imported[0]!}`
          : `Imported ${imported.length} games from ${fileName ?? "file"}`,
      );
      navigate(`/review/${imported[0]!}`);
    });
  };

  const handleFileInput = async (e: Event) => {
    const input = e.target as HTMLInputElement;
    const files = input.files;
    if (!files || files.length === 0) return;
    const texts: string[] = [];
    for (const file of Array.from(files)) {
      texts.push(await file.text());
    }
    // If multiple files selected, handle each; if single .jsonl with many lines, handleFileTexts splits
    if (texts.length === 1) {
      handleFileTexts(texts, files[0]!.name);
    } else {
      handleFileTexts(texts, `${files.length} files`);
    }
    input.value = "";
  };

  const handleDrop = async (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) return;
    const texts: string[] = [];
    const names: string[] = [];
    for (const file of Array.from(files)) {
      texts.push(await file.text());
      names.push(file.name);
    }
    handleFileTexts(texts, names.join(", "));
  };

  const handleArenaClick = async (item: ArenaListItem) => {
    const base = arenaBaseUrl();
    const result = await fetchArenaRecord(base, item.id, arenaDeadline(owner.signal));
    if (!result.ok) {
      setImportError(result.error);
      return;
    }
    const adapted = addArenaRecord(result.record);
    navigate(`/review/${adapted.id}`);
  };

  return (
    <>
    <div
      class={styles.arenaLibrary}
      data-testid="arena-library"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
      classList={{ [styles["arenaLibrary--dragOver"]]: dragOver() }}
    >
      <h3 class={styles.arenaTitle}>Arena Library</h3>
      <p class={styles.arenaHint}>
        Import a recorded arena game via file or server. Drag &amp; drop a JSON
        file here, or use the file picker. Export downloads the local history
        as one JSON file.
      </p>
      <div class={styles.arenaFileRow}>
        <label class={styles.arenaFileLabel} data-testid="arena-file-label">
          <input
            type="file"
            accept=".json,.jsonl,application/json"
            multiple
            onChange={handleFileInput}
            data-testid="arena-file-input"
            class={styles.hiddenInput}
          />
          <span class={styles.arenaFileButton} data-testid="arena-file-button">
            Choose arena JSON
          </span>
        </label>
        <button
          type="button"
          class={styles.arenaFileButton}
          data-testid="history-export-button"
          disabled={historyCount() === 0}
          onClick={handleExport}
        >
          Export history JSON
        </button>
        <button
          type="button"
          class={styles.arenaFileButton}
          data-testid="achievements-open"
          onClick={() => setGalleryOpen(true)}
        >
          Achievements
        </button>
        <Show when={importMessage()}>
          <span class={styles.arenaSuccess} data-testid="arena-import-success">
            {importMessage()}
          </span>
        </Show>
        <Show when={importError()}>
          <span class={styles.arenaError} data-testid="arena-import-error">
            {importError()}
          </span>
        </Show>
      </div>

      <Show when={libraryState().phase === "loading"}>
        <p class={styles.arenaLoading} data-testid="arena-loading">
          Loading arena games…
        </p>
      </Show>
      <Show when={libraryState().phase === "error"}>
        <div class={styles.arenaErrorBox} data-testid="arena-list-error">
          <span>{(libraryState() as Extract<ArenaLibraryState, { phase: "error" }>).message}</span>
          <button type="button" onClick={loadArenaList} data-testid="arena-retry">
            Retry
          </button>
        </div>
      </Show>
      <Show when={libraryState().phase === "unreachable"}>
        <p class={styles.arenaUnreachable} data-testid="arena-unreachable">
          Arena server unreachable — file import still available.
        </p>
      </Show>
      <Show when={libraryState().phase === "ready"}>
        <Show
          when={(libraryState() as Extract<ArenaLibraryState, { phase: "ready" }>).games.length > 0}
          fallback={
            <p class={styles.arenaEmpty} data-testid="arena-empty">
              No arena games on server.
            </p>
          }
        >
          <div
            class={styles.arenaList}
            role="list"
            aria-label="Arena games"
            data-testid="arena-game-list"
          >
            <For each={(libraryState() as Extract<ArenaLibraryState, { phase: "ready" }>).games}>
              {(g) => (
                <button
                  type="button"
                  class={styles.arenaTile}
                  data-arena-id={g.id}
                  data-testid="arena-game-tile"
                  role="listitem"
                  onClick={() => void handleArenaClick(g)}
                >
                  <span class={styles.arenaTileId}>{g.id}</span>
                  <span class={styles.arenaTileMeta}>
                    {g.players.w} vs {g.players.b} · {g.turns} turns ·{" "}
                    {g.outcome.draw
                      ? "Draw"
                      : g.outcome.winner
                        ? `${g.outcome.winner === "w" ? "Blue" : "Red"} wins`
                        : "—"}
                  </span>
                </button>
              )}
            </For>
          </div>
        </Show>
      </Show>
    </div>
    <AchievementsModal
      open={galleryOpen()}
      onClose={() => setGalleryOpen(false)}
      onOpenGame={(id) => {
        setGalleryOpen(false);
        navigate(`/review/${id}`);
      }}
    />
    </>
  );
};

// SPEC: _spec/ml-blind-trial.puml, _spec/ml-cc-tracking.puml
const TrialResults: Component<{ report: ReturnType<typeof trialReport> }> = (props) => {
  const report = props.report;
  if (!report) return <p role="alert">Trial record unavailable. Check this browser’s storage.</p>;
  const backend = import.meta.env.VITE_STARC_WEBGPU === "1" ? "WebLLM" : "CPU";
  const title = report.diagnostic ? "A/B test fixtures" : "Blind " + backend + " trial";
  if (report.blinded) return <p>{title} · {report.completed} of {report.target} completed</p>;
  const percent = (x: number) => (x * 100).toFixed(1);
  const player = report.diagnostic ? "Player" : "Human";
  const groups = "groups" in report ? report.groups : [{ revision: null, arms: [report.frozen, report.challenger] }];
  return (
    <section class={styles.tile} aria-label={backend + " trial results"}>
      <strong>{title} · {report.diagnostic ? "simulated" : "human"} results</strong>
      <For each={groups}>{group =>
        <>
          <Show when={group.revision}><p>Planner · {group.revision}</p></Show>
          <For each={group.arms}>{arm =>
            <p>{player} vs {arm.modelId === report.frozen.modelId ? "Current Frozen" : "Challenger"} ({arm.modelId.slice(0, 8)}) · {arm.wins} wins,
              {" "}{arm.draws} draws, {arm.losses} losses · {percent(arm.humanScore)}% score
              {" "}· {arm.fallbackTurns} fallback turns
              <Show when={arm.telemetry.planningMs.p95 !== null}>
                {" "}· {backend} p95 {arm.telemetry.planningMs.p95?.toFixed(1)} ms
              </Show>
            </p>
          }</For>
        </>
      }</For>
      {"groups" in report
        ? <p>These games span planner revisions. Scores appear separately for each revision.</p>
        : <p>{player} score change against Challenger · {percent(report.humanScoreDelta)} percentage points
          {" "}(95% interval {percent(report.delta95[0])} to {percent(report.delta95[1])}, assuming independent games)</p>}
    </section>
  );
};

const ReviewListShell: Component<{ activeId?: string }> = (props) => {
  const filters = useMatchHistoryFilters();
  const diagnostic = import.meta.env.MODE === "trial-qa";
  const trialId = import.meta.env.DEV && (diagnostic || import.meta.env.MODE === "trial") && import.meta.env.VITE_STARC_TRIAL_ID;
  const report = trialId ? trialReport(FROZEN_MODEL_ID, trialId, diagnostic) : undefined;
  const trialOpponents = report && !report.blinded
    ? new Map(report.assignments.map(game => [
        game.matchId,
        `Trial opponent · ${game.modelId === report.frozen.modelId ? "Current Frozen" : "Challenger"}`,
      ]))
    : undefined;
  const historyFilters = (compact?: boolean) => (
    <MatchHistoryFilters
      colorFilter={filters.colorFilter()}
      setColorFilter={filters.setColorFilter}
      totalPages={filters.totalPages()}
      activePage={filters.activePage()}
      currentDateLabel={filters.currentDateLabel()}
      goToPrev={filters.goToPrev}
      goToNext={filters.goToNext}
      compact={compact}
    />
  );

  return (
    <LiveMatchShell world="eclipse" testId="starchess-review">
      <Screen>
        <MobileBanner href="/" title="Review" data-testid="review-list-banner" />
        <MobileSubBanner data-testid="review-list-filters-mobile">
          <div class={styles.bannerFilters}>{historyFilters(true)}</div>
        </MobileSubBanner>
        <Screen.SidebarInset class={styles.listChrome}>
          <ScreenBackNav href="/" data-testid="review-back-menu">
            {historyFilters()}
          </ScreenBackNav>
        </Screen.SidebarInset>
        <Screen.BoardArea>
          <div class={`${styles.listPane} neon-scroll`}>
            {trialId && <TrialResults report={report} />}
            <MatchList
              games={filters.visibleGames()}
              activeId={props.activeId}
              trialOpponents={trialOpponents}
            />
          </div>
        </Screen.BoardArea>
        <Screen.Footer>
          <div class={styles.footerPane}>
            <ArenaLibrary />
          </div>
        </Screen.Footer>
      </Screen>
    </LiveMatchShell>
  );
};

/** Who won, and which Adjutant tier the human beat — the replay's end-of-game input. */
const reviewAchievements = (record: StarChessGameRecord) => {
  const player = record.playerColor;
  const other = player === "w" ? "b" : "w";
  const winner =
    record.result === "win" ? player : record.result === "loss" ? other : null;
  const opponent = achievementOpponent(record);
  // Only a live game has a human side; an arena import is script vs script.
  return {
    winner,
    opponent: !record.arenaPlayers && opponent ? { [player]: opponent } : undefined,
  };
};

const ReviewDetail: Component<{ record: StarChessGameRecord }> = (props) => {
  const navigate = useNavigate();
  let pack: ReturnType<typeof historyFromRecord> | null = null;
  let loadError: string | null = null;
  try {
    pack = historyFromRecord(props.record);
  } catch (e) {
    loadError = e instanceof Error ? e.message : "Could not open match";
  }

  if (!pack) {
    return (
      <LiveMatchShell world={props.record.map} testId="starchess-review-detail">
        <ReviewListShell activeId={props.record.id} />
        <p class={styles.errorPadded} data-testid="review-load-error">
          {loadError ?? "Could not open match"}
        </p>
      </LiveMatchShell>
    );
  }

  const history = {
    settledSnapshots: pack.settledSnapshots,
    settledResolves: pack.settledResolves,
    startCaption: "Start",
    steps: pack.settledResolves.map((_, i) => ({
      caption: `Turn ${i + 1}`,
    })),
  };

  const isArena = !!props.record.arenaPlayers;
  const final = pack.settledSnapshots.at(-1);
  const matchTitle = {
    resultLine: [formatMatchResultTitle(props.record), final && turnCountLabel(final.turn), strategicFallbackLabel(props.record)]
      .filter(Boolean).join(" · "),
    result: props.record.result,
    matchup: formatMatchLabel(props.record),
  };
  const achievements = reviewAchievements(props.record);
  return (
    <LiveMatchShell world={props.record.map} testId="starchess-review-detail">
      <ReviewDemoScreen
        history={history}
        dynamicTurnDock
        showEvaluation
        matchTitle={matchTitle}
        reviewLabel={
          isArena
            ? `${resultLabel(props.record.result)} · ${formatScriptLabel(props.record.arenaPlayers!.w)} (Blue) vs ${formatScriptLabel(props.record.arenaPlayers!.b)} (Red)`
            : `${resultLabel(props.record.result)} · You ${props.record.playerColor === "w" ? "(Blue)" : "(Red)"}${props.record.opponent ? ` vs ${adjutantKindLabel(props.record.opponent)}` : ""}`
        }
        variant={props.record.map}
        playerColor={props.record.playerColor}
        playerName={props.record.playerName}
        arenaPlayers={props.record.arenaPlayers}
        achievements={achievements}
        onHome={() => navigate("/review")}
      />
    </LiveMatchShell>
  );
};

/**
 * Handles ?game= / ?scfens= import on /review (no :id). Validates before
 * historyFromRecord (which throws on malformed SCFEN) and surfaces UI error.
 */
const ReviewImportHandler: Component = () => {
  const navigate = useNavigate();
  const [importState, setImportState] = createSignal<
    { phase: "idle" } | { phase: "loading"; source: string } | { phase: "error"; message: string }
  >({ phase: "idle" });

  createEffect(() => {
    const search = typeof window !== "undefined" ? window.location.search : "";
    const parsed = readReviewImport(search);
    if (!parsed) return;

    if (parsed.gameId) {
      setImportState({ phase: "loading", source: `game ${parsed.gameId}` });
      const base = arenaBaseUrl();
      const owner = new AbortController();
      onCleanup(() => owner.abort());
      void fetchArenaRecord(base, parsed.gameId, arenaDeadline(owner.signal)).then((res) => {
        if (!res.ok) {
          setImportState({ phase: "error", message: res.error });
          return;
        }
        const adapted = addArenaRecord(res.record);
        // Clear query to avoid re-import loop, then navigate to detail.
        if (typeof window !== "undefined") {
          const url = new URL(window.location.href);
          url.searchParams.delete("game");
          window.history.replaceState({}, "", url.toString());
        }
        navigate(`/review/${adapted.id}`);
      });
    } else if (parsed.scfens) {
      const validation = decodeScfensParam(parsed.scfens);
      if (!validation.ok) {
        setImportState({ phase: "error", message: validation.error });
        return;
      }
      // For scfens short fixture, we can directly add and navigate — synthesize
      // as above. Use historyFromRecord structural check already passed.
      const adapted = addArenaRecord(validation.record);
      if (typeof window !== "undefined") {
        const url = new URL(window.location.href);
        url.searchParams.delete("scfens");
        window.history.replaceState({}, "", url.toString());
      }
      navigate(`/review/${adapted.id}`);
    }
  });

  return (
    <Show when={importState().phase !== "idle"}>
      <div data-testid="review-import-state">
        <Show when={importState().phase === "loading"}>
          <p data-testid="review-import-loading">
            Loading {(importState() as { source: string }).source}…
          </p>
        </Show>
        <Show when={importState().phase === "error"}>
          <p class={styles.errorText} data-testid="review-import-error">
            {(importState() as { message: string }).message}
          </p>
        </Show>
      </div>
    </Show>
  );
};

export const ReviewScreen: Component = () => {
  const params = useParams<{ id?: string }>();
  const id = () => params.id;

  return (
    <Show when={id()} fallback={
      <>
        <ReviewImportHandler />
        <ReviewListShell />
      </>
    }>
      {(matchId) => {
        const record = createMemo(() => getMatchById(matchId()));
        return (
          <Show
            when={record()}
            fallback={
              <>
                <ReviewImportHandler />
                <ReviewListShell activeId={matchId()} />
              </>
            }
          >
            {(g) => <ReviewDetail record={g()} />}
          </Show>
        );
      }}
    </Show>
  );
};
