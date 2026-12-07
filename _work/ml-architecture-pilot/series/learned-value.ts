// SPEC: _spec/ml-architecture-series.puml, _spec/ml-value-curve.puml
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { openGame, settleGame, type GamePlans } from "../../../packages/contracts/src/game-session";
import type { LadderSnapshotContext } from "../../../packages/runtime/src/ladder/drivers";
import { deriveLadderStream } from "../../../packages/runtime/src/ladder/rng";
import { strategicDriver } from "../../../packages/runtime/src/ladder/strategic-script";
import { drawStream } from "../../../packages/runtime/src/rng";
import {
  beginScTurn,
  CC_MAX_LIVES,
  MAX_GAME_TURNS,
  MAX_STORED_MATERIAL,
  placementToMap,
  scOutcome,
  UNIT_COST,
  type ScFenSnapshot,
  type StarChessColor,
} from "../../../packages/starchess-core/src/engine/index";
import { replyScenarios, resolvePlans, select, value, type SearchEvaluator } from "../search";
import { snapshotContext, trainingOpenings, type PanelOpening } from "./panel";

type Side = StarChessColor;
type Bank = Record<Side, number>;
type Sample = { features: number[]; heuristic: number; turn: number; side: Side };
type LabeledSample = Sample & { target: number };
export type ValueTrainingGame = {
  opening: PanelOpening;
  searchSeats: readonly Side[];
  winner: Side | null;
  turns: number;
  samples: readonly LabeledSample[];
};

const SIDES = ["w", "b"] as const;
const FEATURES = [
  "intercept", "cc-lives", "minerals", "gas", "materiel",
  "runner-count", "runner-progress", "knight-count", "rook-count", "queen-count",
  "cc-pressure", "endgame-cc-lives", "endgame-materiel",
] as const;
const SETTINGS = {
  version: "starchess.outcome-ridge.v1",
  selfPlayOpenings: 6,
  strategicPairOpenings: 6,
  sampleEvery: 2,
  terminalScale: 100,
  discountPerWindow: 0.985,
  ridge: 0.25,
  correctionWeight: 0.35,
  maxCorrection: 20,
  maxNonterminalValue: 99,
} as const;

const opposite = (side: Side): Side => side === "w" ? "b" : "w";
const bounded = (value: number, maximum: number): number => Math.max(-maximum, Math.min(maximum, value));

function squareDistance(left: string, right: string): number {
  return Math.max(Math.abs(left.charCodeAt(0) - right.charCodeAt(0)), Math.abs(Number(left[1]) - Number(right[1])));
}

function features(snapshot: ScFenSnapshot, bank: Bank, side: Side): number[] {
  const opponent = opposite(side);
  const board = placementToMap(snapshot.placement);
  const centers: Partial<Record<Side, string>> = {};
  for (const [at, piece] of board) {
    if (piece.type === "k") centers[piece.color] = at;
  }
  let materiel = 0;
  let runners = 0;
  let runnerProgress = 0;
  let knights = 0;
  let rooks = 0;
  let queens = 0;
  let pressure = 0;
  for (const [at, piece] of board) {
    if (piece.type === "k") continue;
    const sign = piece.color === side ? 1 : -1;
    materiel += sign * UNIT_COST[piece.type];
    if (piece.type === "p") {
      runners += sign;
      runnerProgress += sign * (piece.color === "w" ? Number(at[1]) - 1 : 8 - Number(at[1]));
    }
    if (piece.type === "n") knights += sign;
    if (piece.type === "r") rooks += sign;
    if (piece.type === "q") queens += sign;
    const target = centers[opposite(piece.color)];
    if (target) pressure += sign * UNIT_COST[piece.type] * (1 - squareDistance(at, target) / 7);
  }
  const ccLives = (snapshot.ccLives[side] - snapshot.ccLives[opponent]) / CC_MAX_LIVES;
  const phase = snapshot.turn / MAX_GAME_TURNS;
  return [
    1, ccLives, (bank[side] - bank[opponent]) / MAX_STORED_MATERIAL, (snapshot.gas[side] - snapshot.gas[opponent]) / 3,
    materiel / 20, runners / 6, runnerProgress / 24, knights / 4, rooks / 4, queens / 3,
    pressure / 16, phase * ccLives, phase * materiel / 20,
  ];
}

function projectedSample(snapshot: ScFenSnapshot, context: LadderSnapshotContext, plan: GamePlans[Side]): Sample | undefined {
  const { side } = context;
  const scenarios = replyScenarios(snapshot, context);
  const averaged = FEATURES.map(() => 0);
  let heuristic = 0;
  let nonterminalMass = 0;
  for (const scenario of scenarios) {
    const probability = scenario.weight / scenario.replies.length;
    for (const reply of scenario.replies) {
      const plans = side === "w" ? { w: plan, b: reply } : { w: reply, b: plan };
      const transition = resolvePlans(scenario.parent, scenario.bank, plans);
      if (!transition) return;
      const assessed = scOutcome(transition.settled) ? transition.settled : beginScTurn(transition.settled).next;
      heuristic += probability * value(assessed, transition.bank, side);
      if (scOutcome(assessed)) continue;
      nonterminalMass += probability;
      const leaf = features(assessed, transition.bank, side);
      for (const index of averaged.keys()) averaged[index]! += probability * leaf[index]!;
    }
  }
  if (nonterminalMass === 0) return;
  assert(nonterminalMass <= 1 + 1e-9);
  return { features: averaged, heuristic, side, turn: snapshot.turn + 1 };
}

async function playTrainingGame(opening: PanelOpening, searchSeats: readonly Side[]): Promise<ValueTrainingGame> {
  assert.equal(strategicDriver.kind, "snapshot");
  const samples: Sample[] = [];
  let session = structuredClone(opening.opening.session);
  const scope = `learned-value:${opening.seedIndex}:${searchSeats.join("")}`;
  const streams = {
    w: deriveLadderStream(scope, "w", "strategic"),
    b: deriveLadderStream(scope, "b", "strategic"),
  };
  let windows = 0;
  while (session.phase !== "terminal") {
    session = openGame(session).session;
    if (session.phase === "terminal") break;
    const plans: GamePlans = { w: [], b: [] };
    for (const side of SIDES) {
      const rng = () => {
        const draw = drawStream(streams[side]);
        streams[side] = draw.after;
        return draw.uniform;
      };
      const context = snapshotContext(session, side, rng);
      if (!searchSeats.includes(side)) {
        plans[side] = (await strategicDriver.plan(session.snapshot, context)).actions;
        continue;
      }
      plans[side] = select(session.snapshot, context).selected;
      if (windows % SETTINGS.sampleEvery !== 0) continue;
      const sample = projectedSample(session.snapshot, context, plans[side]);
      if (sample) samples.push(sample);
    }
    session = settleGame(session, plans).session;
    windows++;
  }
  const outcome = scOutcome(session.snapshot);
  assert(outcome);
  const turns = session.snapshot.turn;
  return {
    opening,
    searchSeats,
    winner: outcome.winner,
    turns,
    samples: samples.map(sample => ({
      ...sample,
      target: (outcome.winner === null ? 0 : outcome.winner === sample.side ? 1 : -1)
        * SETTINGS.terminalScale * SETTINGS.discountPerWindow ** Math.max(0, turns - sample.turn),
    })),
  };
}

function weightsFor(games: readonly ValueTrainingGame[]): number[] {
  const countByOpening = new Map<string, number>();
  for (const game of games) {
    assert(game.samples.length > 0, "Training game has no usable projected samples");
    countByOpening.set(game.opening.identity, (countByOpening.get(game.opening.identity) ?? 0) + 1);
  }
  return games.map(game => 1 / (countByOpening.size * countByOpening.get(game.opening.identity)! * game.samples.length));
}

function ridgeCoefficients(games: readonly ValueTrainingGame[]): number[] {
  const weights = weightsFor(games);
  const size = FEATURES.length;
  const covariance: number[][] = Array.from({ length: size }, (_, row) =>
    Array.from({ length: size }, (_, column) => row === column ? SETTINGS.ridge : 0));
  const differences = Array<number>(size).fill(0);
  for (const [gameIndex, game] of games.entries()) {
    const weight = weights[gameIndex]!;
    for (const sample of game.samples) {
      for (const [row, value] of sample.features.entries()) {
        differences[row]! += weight * value * (sample.target - sample.heuristic);
        for (const [column, otherValue] of sample.features.entries()) {
          covariance[row]![column]! += weight * value * otherValue;
        }
      }
    }
  }
  const lower = covariance.map(row => row.map(() => 0));
  for (const row of lower.keys()) {
    for (let column = 0; column <= row; column++) {
      let entry = covariance[row]![column]!;
      for (let index = 0; index < column; index++) entry -= lower[row]![index]! * lower[column]![index]!;
      lower[row]![column] = row === column ? Math.sqrt(entry) : entry / lower[column]![column]!;
    }
  }
  const intermediate = Array<number>(size).fill(0);
  const coefficient = Array<number>(size).fill(0);
  for (let row = 0; row < size; row++) {
    let numerator = differences[row]!;
    for (let index = 0; index < row; index++) numerator -= lower[row]![index]! * intermediate[index]!;
    intermediate[row] = numerator / lower[row]![row]!;
  }
  for (let row = size - 1; row >= 0; row--) {
    let numerator = intermediate[row]!;
    for (let index = row + 1; index < size; index++) numerator -= lower[index]![row]! * coefficient[index]!;
    coefficient[row] = numerator / lower[row]![row]!;
  }
  assert(coefficient.every(Number.isFinite));
  const residual = covariance.map((row, index) => Math.abs(dot(row, coefficient) - differences[index]!));
  assert(Math.max(...residual) < 1e-8, "Ridge normal-equation residual exceeds tolerance");
  return coefficient;
}

function dot(left: readonly number[], right: readonly number[]): number {
  return left.reduce((sum, value, index) => sum + value * right[index]!, 0);
}

function errorMetrics(games: readonly ValueTrainingGame[], coefficients: ReadonlyMap<string, readonly number[]>) {
  const weights = weightsFor(games);
  let baseline = 0;
  let learned = 0;
  for (const [index, game] of games.entries()) {
    for (const sample of game.samples) {
      const prediction = sample.heuristic + dot(coefficients.get(game.opening.identity)!, sample.features) * SETTINGS.correctionWeight;
      baseline += weights[index]! * (sample.heuristic - sample.target) ** 2;
      learned += weights[index]! * (prediction - sample.target) ** 2;
    }
  }
  return { baseline: Math.sqrt(baseline), learned: Math.sqrt(learned) };
}

const openingBlockSize = SETTINGS.selfPlayOpenings + SETTINGS.strategicPairOpenings;

export async function collectValueGames(
  openings: readonly PanelOpening[],
  options: { onBlock?: (progress: { openings: number; games: number }) => void } = {},
): Promise<readonly ValueTrainingGame[]> {
  assert(openings.length > 0 && openings.length % openingBlockSize === 0, "Value training requires complete opening blocks");
  assert.equal(new Set(openings.map(opening => opening.identity)).size, openings.length);
  const games: ValueTrainingGame[] = [];
  for (const [index, opening] of openings.entries()) {
    if (index % openingBlockSize < SETTINGS.selfPlayOpenings) {
      games.push(await playTrainingGame(opening, SIDES));
    } else {
      for (const side of SIDES) games.push(await playTrainingGame(opening, [side]));
    }
    if ((index + 1) % openingBlockSize === 0) {
      options.onBlock?.({ openings: index + 1, games: games.length });
    }
  }
  return games;
}

export function fitLearnedValue(games: readonly ValueTrainingGame[]) {
  const usable = games.filter(game => game.samples.length > 0);
  const openings = [...new Set(usable.map(game => game.opening.identity))];
  assert(openings.length >= 2, "Value training requires samples from two or more openings");
  const coefficients = Object.freeze(ridgeCoefficients(usable));
  const modelId = createHash("sha256").update(JSON.stringify([SETTINGS, FEATURES, coefficients])).digest("hex");
  const digest = createHash("sha256");
  for (const game of games) digest.update(JSON.stringify([game.opening.identity, game.searchSeats, game.winner, game.samples]));
  const dataSha256 = digest.digest("hex");
  const evaluate: SearchEvaluator = (snapshot, bank, side, heuristic) => {
    const delta = SETTINGS.correctionWeight * dot(coefficients, features(snapshot, bank, side));
    return bounded(heuristic + bounded(delta, SETTINGS.maxCorrection), SETTINGS.maxNonterminalValue);
  };
  const leaveOneOpeningOut = new Map(openings.map(identity =>
    [identity, ridgeCoefficients(usable.filter(game => game.opening.identity !== identity))]));
  return {
    evaluate,
    modelId,
    evidence: {
      settings: SETTINGS,
      featureNames: FEATURES,
      coefficients,
      dataSha256,
      games: games.map(game => ({
        seedIndex: game.opening.seedIndex,
        identity: game.opening.identity,
        searchSeats: game.searchSeats,
        winner: game.winner,
        turns: game.turns,
        samples: game.samples.length,
      })),
      samples: games.reduce((sum, game) => sum + game.samples.length, 0),
      ...(usable.length === games.length ? {} : { gamesWithoutSamples: games.length - usable.length }),
      trainingRmseUnclipped: errorMetrics(usable, new Map(openings.map(identity => [identity, coefficients]))),
      leaveOneOpeningOutRmseUnclipped: errorMetrics(usable, leaveOneOpeningOut),
    },
  };
}

export async function prepareLearnedValue() {
  const openings = trainingOpenings().slice(0, openingBlockSize);
  assert.equal(openings.length, openingBlockSize);
  return fitLearnedValue(await collectValueGames(openings));
}

if (import.meta.main) {
  const { modelId, evidence } = await prepareLearnedValue();
  console.log(JSON.stringify({ modelId, evidence }, null, 2));
}
