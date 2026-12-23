// SPEC: _spec/ml-blind-trial.puml, _spec/ml-cc-tracking.puml
import { MAX_GAME_TURNS } from "@chess-coach/starchess-core";

const TARGET = 100;
const PLANNER_REVISION = "ml-cc-v1";
const backendFor = (diagnostic: boolean) =>
  (diagnostic || import.meta.env.MODE === "trial") && import.meta.env.VITE_STARC_WEBGPU === "1" ? "webllm" as const : "cpu" as const;
const storageKey = (diagnostic: boolean) => {
  if (!diagnostic) return backendFor(false) === "webllm" ? "starchess_ml_trial_webllm_v1" : "starchess_ml_trial_v1";
  return backendFor(diagnostic) === "webllm" ? "starchess_ml_trial_diagnostic_webllm_v1" : "starchess_ml_trial_diagnostic_v1";
};

const fallbackReasons = [
  "startup-timeout", "unavailable", "worker-error", "timeout", "pending",
  "rejected", "model-mismatch", "backend-mismatch", "invalid-plan", "stale", "admission",
] as const;
export type FallbackReason = typeof fallbackReasons[number];
type Backend = ReturnType<typeof backendFor>;
type Sample = { elapsedMs: number } & (
  | { backend: Backend; fallback: null }
  | { backend: "strategic"; fallback: FallbackReason }
);

type Result = "win" | "loss" | "draw";
type Game = {
  matchId: string; modelId: string; turns: string[]; result: Result | null; telemetry?: (Sample | null)[];
  plannerRevision?: typeof PLANNER_REVISION | "mixed";
};
type Ledger = {
  v: 1;
  diagnostic: boolean;
  backend?: Backend;
  frozenId: string;
  challengerId: string;
  schedule: (0 | 1)[];
  games: Game[];
  retired: string[];
  generation: number;
};

const validId = (id: unknown): id is string =>
  typeof id === "string" && id.length > 0 && id.trim() === id;
const validResult = (result: unknown): result is Result =>
  result === "win" || result === "loss" || result === "draw";

function randomSchedule() {
  const arms = Array.from({ length: TARGET }, (_, i): 0 | 1 => i % 2 === 0 ? 0 : 1);
  const random = crypto.getRandomValues(new Uint32Array(TARGET));
  for (let i = arms.length - 1; i > 0; --i) {
    const j = Math.floor(random[i]! / 2 ** 32 * (i + 1));
    [arms[i], arms[j]] = [arms[j]!, arms[i]!];
  }
  return arms;
}

const assigned = (ledger: Ledger, index: number) =>
  ledger.schedule[index] === 0 ? ledger.frozenId : ledger.challengerId;

function eligible(ledger: Ledger, game: Game) {
  if (!game.turns.length) return false;
  if (ledger.diagnostic || ledger.backend !== "webllm") return true;
  return game.turns.every((id, turn) => id === game.modelId && game.telemetry?.[turn]?.backend === "webllm");
}

function validSample(sample: Sample, source: string, backend: Backend) {
  if (!sample || !Number.isFinite(sample.elapsedMs) || sample.elapsedMs < 0 ||
      sample.elapsedMs > Number.MAX_SAFE_INTEGER || Object.keys(sample).length !== 3) return false;
  return source === "strategic"
    ? sample.backend === "strategic" && fallbackReasons.includes(sample.fallback)
    : sample.backend === backend && sample.fallback === null;
}

function validLedger(ledger: Ledger, frozenId: string, challengerId: string, diagnostic: boolean) {
  if (ledger?.v !== 1 || ledger.diagnostic !== diagnostic ||
      (ledger.backend === undefined ? "cpu" : ledger.backend) !== backendFor(diagnostic) ||
      ledger.frozenId !== frozenId || ledger.challengerId !== challengerId ||
      !Number.isSafeInteger(ledger.generation) || ledger.generation < 1 ||
      !Array.isArray(ledger.schedule) || ledger.schedule.length !== TARGET ||
      ledger.schedule.some(arm => arm !== 0 && arm !== 1) ||
      ledger.schedule.filter(arm => arm === 0).length !== TARGET / 2 ||
      !Array.isArray(ledger.games) || ledger.games.length > TARGET ||
      !Array.isArray(ledger.retired) || !ledger.retired.every(validId) ||
      ledger.generation < ledger.games.length + ledger.retired.length) return false;

  const seen = new Set(ledger.retired);
  if (seen.size !== ledger.retired.length) return false;
  return ledger.games.every((game, i) => {
    if (!validId(game?.matchId) || seen.has(game.matchId) || game.modelId !== assigned(ledger, i) ||
        (game.plannerRevision !== undefined && game.plannerRevision !== PLANNER_REVISION && game.plannerRevision !== "mixed") ||
        !Array.isArray(game.turns) || game.turns.length > MAX_GAME_TURNS ||
        !game.turns.every(id => id === game.modelId || id === "strategic")) return false;
    if (game.telemetry !== undefined && (!Array.isArray(game.telemetry) ||
        game.telemetry.length !== game.turns.length || !game.telemetry.every((sample, turn) =>
          sample === null || validSample(sample, game.turns[turn]!, backendFor(diagnostic))))) return false;
    seen.add(game.matchId);
    return game.result === null ? i === ledger.games.length - 1
      : validResult(game.result) && eligible(ledger, game);
  });
}

function read(frozenId: string, challengerId: string, diagnostic: boolean): Ledger | null | undefined {
  if (!validId(frozenId) || !validId(challengerId) || frozenId === challengerId ||
      frozenId === "strategic" || challengerId === "strategic" || typeof diagnostic !== "boolean") return;
  try {
    const raw = localStorage.getItem(storageKey(diagnostic));
    if (raw === null) return null;
    const ledger: Ledger = JSON.parse(raw);
    return validLedger(ledger, frozenId, challengerId, diagnostic) ? ledger : undefined;
  } catch {
    return;
  }
}

function persist(ledger: Ledger) {
  try {
    localStorage.setItem(storageKey(ledger.diagnostic), JSON.stringify(ledger));
    return true;
  } catch {
    return false;
  }
}

export function canResumeTrial(matchId: string, frozenId: string, challengerId: string, diagnostic = false) {
  const last = read(frozenId, challengerId, diagnostic)?.games.at(-1);
  return last?.result === null && last.matchId === matchId;
}

function retire(ledger: Ledger) {
  ledger.retired.push(ledger.games.pop()!.matchId);
}

export function beginTrial(matchId: string, frozenId: string, challengerId: string, diagnostic = false) {
  if (!validId(matchId)) return;
  const backend = backendFor(diagnostic);
  let ledger = read(frozenId, challengerId, diagnostic);
  if (ledger === undefined) return;
  if (ledger === null) {
    try {
      ledger = {
        v: 1, diagnostic, backend, frozenId, challengerId, schedule: randomSchedule(),
        games: [], retired: [], generation: 0,
      };
    } catch {
      return;
    }
  }
  if (ledger.retired.includes(matchId) ||
      ledger.games.some(game => game.matchId === matchId && game.result !== null)) return;
  const last = ledger.games.at(-1);
  if (last?.result === null && last.matchId !== matchId) retire(ledger);
  if (last?.matchId !== matchId) {
    if (ledger.games.length >= TARGET) return;
    ledger.games.push({ matchId, modelId: assigned(ledger, ledger.games.length), plannerRevision: PLANNER_REVISION, turns: [], result: null });
  }

  const generation = ++ledger.generation;
  if (!Number.isSafeInteger(generation) || !persist(ledger)) return;
  const modelId = ledger.games.at(-1)!.modelId;
  let closed = false;
  const update = (change: (state: Ledger, game: Game) => void) => {
    if (closed) return;
    const current = read(frozenId, challengerId, diagnostic);
    const game = current?.games.at(-1);
    if (!current || current.generation !== generation || game?.result !== null ||
        game.matchId !== matchId || game.modelId !== modelId) {
      closed = true;
      return;
    }
    change(current, game);
    closed = !persist(current) || game.result !== null || current.games.at(-1) !== game;
  };

  return {
    modelId,
    backend,
    record(turn: number, actualModelId: string, sample?: Sample) {
      update((state, game) => {
        if (!Number.isInteger(turn) || turn < 0 || turn >= MAX_GAME_TURNS || turn > game.turns.length ||
            (actualModelId !== modelId && actualModelId !== "strategic") ||
            (turn < game.turns.length && game.turns[turn] !== actualModelId) ||
            (sample !== undefined && !validSample(sample, actualModelId, backend))) {
          retire(state);
          return;
        }
        if (turn < game.turns.length) return;
        game.plannerRevision ??= turn === 0 ? PLANNER_REVISION : "mixed";
        if (sample || game.telemetry) {
          game.telemetry ??= Array(turn).fill(null);
          game.telemetry.push(sample ?? null);
        }
        game.turns.push(actualModelId);
      });
    },
    finish(result: Result) {
      update((state, game) => {
        if (!validResult(result) || !eligible(state, game)) retire(state);
        else game.result = result;
      });
    },
  };
}

function hoeffding95(mean: number, inverseN: number, floor: number) {
  const radius = Math.sqrt(Math.log(40) * inverseN / 2);
  return [Math.max(floor, mean - radius), Math.min(1, mean + radius)] as const;
}

function summarize(games: Game[], modelId: string) {
  const arm = games.filter(game => game.modelId === modelId);
  const wins = arm.filter(game => game.result === "win").length;
  const draws = arm.filter(game => game.result === "draw").length;
  const losses = arm.length - wins - draws;
  const humanScore = (wins + 0.5 * draws) / arm.length;
  const turns = arm.flatMap(game => game.turns);
  const samples = arm.flatMap(game => game.telemetry ?? []).filter(sample => sample !== null);
  const times = samples.filter(sample => sample.backend !== "strategic").map(sample => sample.elapsedMs).sort((a, b) => a - b);
  const percentile = (p: number) => times[Math.ceil(times.length * p) - 1] ?? null;
  return {
    modelId, games: arm.length, wins, draws, losses, humanScore,
    humanScore95: hoeffding95(humanScore, 1 / arm.length, 0),
    turns: turns.length, fallbackTurns: turns.filter(id => id === "strategic").length,
    telemetry: {
      unmeasured: turns.length - samples.length,
      cpu: samples.filter(sample => sample.backend === "cpu").length,
      webllm: samples.filter(sample => sample.backend === "webllm").length,
      planningMs: { p50: percentile(0.5), p95: percentile(0.95), max: percentile(1) },
      fallbackReasons: Object.fromEntries(fallbackReasons.map(reason =>
        [reason, samples.filter(sample => sample.fallback === reason).length])),
    },
  };
}

export function trialReport(frozenId: string, challengerId: string, diagnostic = false) {
  const ledger = read(frozenId, challengerId, diagnostic);
  if (ledger === undefined) return;
  const completed = ledger?.games.filter(game => game.result !== null).length ?? 0;
  const progress = { completed, target: TARGET, diagnostic };
  if (!ledger || completed < TARGET) return { ...progress, blinded: true as const };
  const revisionOf = (game: Game) => game.plannerRevision ?? "legacy";
  const revisions = new Set(ledger.games.map(revisionOf));
  if (revisions.size > 1 || revisions.has("mixed")) {
    const groups = Array.from(revisions, revision => {
      const games = ledger.games.filter(game => revisionOf(game) === revision);
      const arms = [frozenId, challengerId].filter(id => games.some(game => game.modelId === id));
      return { revision, arms: arms.map(id => summarize(games, id)) };
    });
    return {
      ...progress, blinded: false as const, groups, assignments: ledger.games,
      frozen: { modelId: frozenId }, challenger: { modelId: challengerId },
    };
  }
  const frozen = summarize(ledger.games, frozenId);
  const challenger = summarize(ledger.games, challengerId);
  const humanScoreDelta = challenger.humanScore - frozen.humanScore;
  return {
    ...progress, blinded: false as const, frozen, challenger, humanScoreDelta,
    delta95: hoeffding95(humanScoreDelta, 1 / frozen.games + 1 / challenger.games, -1),
    intervalMethod: "Hoeffding 95% assuming independent games",
    assignments: ledger.games,
  };
}
