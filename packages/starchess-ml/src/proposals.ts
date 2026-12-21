// SPEC: _spec/ml-architecture-series.puml
import { decodeObservation } from "@chess-coach/contracts";
import { planKey } from "@chess-coach/contracts/plan";
import { enumerateCandidates } from "@chess-coach/policy";
import { adjacentSquares, applyCandidate } from "@chess-coach/starchess-core";
import {
  classicalRewriteCoordinatesAfterB, findCC, scMovesFor, scMovesFrom, spawnCCAnchorFromMap, specialGasCost, UNIT_COST,
  type ScActionInput, type ScFenSnapshot, type ScMove, type ScPiece, type Square, type StarChessColor,
} from "@chess-coach/starchess-core/engine";
import type { MlPlanningContext } from "./context";
import type { Plan } from "./search";
import { visibleMineParent } from "./tactics";

export const EXPANDED_PROPOSAL_COUNT = 256;
type Board = Map<Square, ScPiece>;

function classical({ from, to, color, promotion }: ScMove): ScActionInput {
  return { kind: "classical", timing: "C", color, from, to, ...(promotion && { promotion }) };
}

function* deployments(board: Board, moves: ScMove[], side: StarChessColor, minerals: number): Generator<Plan> {
  const center = findCC(board, side);
  if (!center) return;
  const direction = side === "w" ? 1 : -1;
  for (const move of moves) {
    const action = classical(move);
    const ring = spawnCCAnchorFromMap(board, side, "F", [action]);
    const targets = adjacentSquares(ring.commandCenter!, ring.allyOccupied)
      .filter(at => at !== move.to && ((at === move.from && !move.firesInPlace) || board.get(at)?.color !== side))
      .sort((a, b) => direction * (Number(b[1]) - Number(a[1])));
    for (const to of targets) {
      for (const unit of ["p", "n", "b", "r", "q"] as const) {
        if (UNIT_COST[unit] <= minerals) yield [action, { kind: "deploy", timing: "F", color: side, from: center, to, unit }];
      }
    }
  }
}

function* continuations(board: Board, singles: Plan, side: StarChessColor): Generator<Plan> {
  for (const special of singles) {
    if (special.timing !== "B" || !special.to || (special.kind !== "deploy" && special.kind !== "stimStep")) continue;
    if (board.get(special.to)?.color === side) continue;
    const advanced = new Map(board);
    if (special.kind === "stimStep") advanced.delete(special.from);
    advanced.set(special.to, { color: side, type: special.unit ?? special.promotion ?? "p" });
    const moves = special.kind === "stimStep"
      ? scMovesFor(advanced, side).filter(move => move.from === special.to || move.to === special.from)
      : scMovesFrom(advanced, special.to, side);
    for (const move of moves) {
      if (!move.dropsAtResolve) yield [special, classical(move)];
    }
  }
}

function* combinations(moves: ScMove[], singles: Plan): Generator<Plan> {
  for (const special of singles) {
    if (special.kind !== "stimStep" && special.kind !== "spiderMine" && special.kind !== "siegeMode") continue;
    for (const move of moves) {
      if (special.kind !== "stimStep" && move.from !== special.from) continue;
      yield special.timing === "B" ? [special, classical(move)] : [classical(move), special];
    }
  }
}

export function expandedPlans(snapshot: ScFenSnapshot, context: MlPlanningContext, observationJson: string, shortlist: readonly Plan[]) {
  const { side, bank } = context;
  const observation = decodeObservation(observationJson);
  if (observation.side !== side) throw new Error("ML proposal side mismatch");
  const parent = visibleMineParent(snapshot, side);
  const board: Board = new Map();
  const unknown = new Set<Square>();
  for (const cell of observation.cells) {
    if (cell.visibility === "unknown") unknown.add(cell.square);
    else if (cell.piece) board.set(cell.square, cell.piece);
  }
  const moves = scMovesFor(board, side, { mines: parent.mines, siegedTanks: observation.own.siegedTanks })
    .filter(move => !move.dropsAtResolve)
    .sort((a, b) => Number(!!b.capture || b.promotes) - Number(!!a.capture || a.promotes));
  const enumerated = enumerateCandidates(observationJson).candidates.map(candidate => candidate.actions);
  const singles = enumerated.filter(plan => plan.length === 1).flat();
  const sources: Iterator<Plan>[] = [
    continuations(board, singles, side),
    combinations(moves, singles),
    enumerated.values(),
  ];
  if (observation.own.gas >= specialGasCost("deploy")) {
    sources.push(deployments(board, moves, side, Math.min(bank[side], observation.own.minerals)));
  }
  const seen = new Set(shortlist.map(planKey));
  const additions: Plan[] = [];
  while (sources.length && shortlist.length + additions.length < EXPANDED_PROPOSAL_COUNT) {
    const source = sources.shift()!;
    const next = source.next();
    if (next.done) continue;
    sources.push(source);
    const plan: Plan = next.value;
    if (plan.some(action => {
      if (action.timing === "C" && !action.promotion && board.get(action.from)?.type === "p") {
        const rewritten = classicalRewriteCoordinatesAfterB(plan, action);
        return rewritten?.to[1] === (side === "w" ? "8" : "1");
      }
      if (action.kind === "deploy" && action.unit && UNIT_COST[action.unit] > bank[side]) return true;
      return (action.kind === "tacticalJump" || action.kind === "deploy") && action.to && unknown.has(action.to);
    })) continue;
    const key = planKey(plan);
    if (seen.has(key)) continue;
    seen.add(key);
    if (applyCandidate(parent, { actions: [...plan], score: 0 }, side)) additions.push(plan);
  }
  return additions;
}
