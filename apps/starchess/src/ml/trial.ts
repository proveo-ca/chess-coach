// SPEC: _spec/ml-blind-trial.puml
import { MAX_GAME_TURNS } from "@chess-coach/starchess-core";

const TARGET = 100;
const storageKey = (diagnostic: boolean) =>
  diagnostic ? "starchess_ml_trial_diagnostic_v1" : "starchess_ml_trial_v1";

type Result = "win" | "loss" | "draw";
type Game = { matchId: string; modelId: string; turns: string[]; result: Result | null };
type Ledger = {
  v: 1;
  diagnostic: boolean;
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

function validLedger(ledger: Ledger, frozenId: string, challengerId: string, diagnostic: boolean) {
  if (ledger?.v !== 1 || ledger.diagnostic !== diagnostic ||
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
        !Array.isArray(game.turns) || game.turns.length > MAX_GAME_TURNS ||
        !game.turns.every(id => id === game.modelId || id === "strategic")) return false;
    seen.add(game.matchId);
    return game.result === null ? i === ledger.games.length - 1
      : validResult(game.result) && game.turns.length > 0;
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
  let ledger = read(frozenId, challengerId, diagnostic);
  if (ledger === undefined) return;
  if (ledger === null) {
    try {
      ledger = {
        v: 1, diagnostic, frozenId, challengerId, schedule: randomSchedule(),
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
    ledger.games.push({ matchId, modelId: assigned(ledger, ledger.games.length), turns: [], result: null });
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
    record(turn: number, actualModelId: string) {
      update((state, game) => {
        if (!Number.isInteger(turn) || turn < 0 || turn >= MAX_GAME_TURNS || turn > game.turns.length ||
            (actualModelId !== modelId && actualModelId !== "strategic") ||
            (turn < game.turns.length && game.turns[turn] !== actualModelId)) {
          retire(state);
          return;
        }
        game.turns[turn] = actualModelId;
      });
    },
    finish(result: Result) {
      update((state, game) => {
        if (!validResult(result) || !game.turns.length) retire(state);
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
  return {
    modelId, games: arm.length, wins, draws, losses, humanScore,
    humanScore95: hoeffding95(humanScore, 1 / arm.length, 0),
    turns: turns.length, fallbackTurns: turns.filter(id => id === "strategic").length,
  };
}

export function trialReport(frozenId: string, challengerId: string, diagnostic = false) {
  const ledger = read(frozenId, challengerId, diagnostic);
  if (ledger === undefined) return;
  const completed = ledger?.games.filter(game => game.result !== null).length ?? 0;
  const progress = { completed, target: TARGET, diagnostic };
  if (!ledger || completed < TARGET) return { ...progress, blinded: true as const };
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
