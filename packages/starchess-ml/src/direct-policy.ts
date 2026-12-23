// SPEC: _spec/ml-direct-policy.puml
import { decodeObservation } from "@chess-coach/contracts";
import { createPlanGrammar, MAX_CANDIDATE_ACTIONS, relativeSquare } from "@chess-coach/policy";
import { appendTimeSpecialAnchor, classicalActorAt, type Square } from "@chess-coach/starchess-core/engine";
import { PARAMS, sequenceForward, token, type Prefix, type SequenceRow } from "./sequence";

export { PARAMS };

export function directContext(observation: string, hostileMines: readonly Square[] = []): (prefix: Prefix) => SequenceRow[] {
  const grammar = createPlanGrammar(observation);
  const { side, turn, own, cells, memory } = decodeObservation(observation);
  const at = (square: Square) => relativeSquare(square, side);
  const remembered = new Map(memory.map(m => [m.square, m]));
  const pieces = new Map(own.pieces.map(p => [p.square, p.piece]));
  const board = new Array<string>(64);
  const mined = new Set<Square>();
  for (const cell of cells) {
    if (cell.visibility === "lit" && hostileMines.includes(cell.square)) mined.add(cell.square);
    const old = remembered.get(cell.square);
    const symbol = cell.visibility === "unknown" ? (old ? `?${old.piece.type}${turn - old.observedTurn}` : "?")
      : !cell.piece ? "-" : cell.piece.color === side ? cell.piece.type.toUpperCase() : cell.piece.type;
    board[at(cell.square)] = symbol + (mined.has(cell.square) ? "#" : own.mines.includes(cell.square) ? "*" : "") +
      (own.siegedTanks.includes(cell.square) ? "!" : "");
  }
  const state = [
    `turn:${turn}`, `hp:${own.ccLives}`, `minerals:${own.minerals}`, `gas:${own.gas}`,
    `income:${own.gasIncome}`, `pieces:${own.pieces.length}`,
    ...Array.from({ length: 8 }, (_, file) => `file:${file}:${board.slice(file * 8, file * 8 + 8).join("/")}`),
  ].map(token);
  return (prefix: Prefix) => {
    const context = [...state, token(`count:${prefix.length}`)];
    prefix.forEach((a, i) => {
      const choice = a.kind === "deploy" ? a.unit : "promotion" in a ? a.promotion : "";
      context.push(token(`step:${i}:${a.timing}:${a.kind}:${choice}`),
        token(`path:${i}:${at(a.from)}:${"to" in a ? at(a.to) : "-"}`));
    });
    const rows: SequenceRow[] = [{ action: null, features: context.concat(token("STOP")) }];
    for (const action of grammar.next(prefix)) {
      const { kind, timing, from } = action;
      if (kind === "spiderMine" && mined.has(appendTimeSpecialAnchor(prefix, side, from, timing))) continue;
      const to = "to" in action ? action.to : from;
      const src = at(from), dst = at(to);
      const file = dst >> 3, rank = dst % 8;
      const dx = file - (src >> 3), dy = rank - src % 8;
      const actor = kind === "deploy" ? action.unit : kind === "classical"
        ? classicalActorAt(pieces, prefix, side, from)?.type : pieces.get(from)?.type;
      const target = board[dst];
      const features = [
        kind, timing, `${kind}:${timing}`, `unit:${actor}`, `${kind}:${actor}`, `target:${target}`,
        `${actor}:${target}`, `src:${src}`, `dst:${dst}`, `rank:${rank}`, `file:${file}`,
        `dx:${dx}`, `dy:${dy}`, `${kind}:${dx}:${dy}`, `${actor}:rank:${rank}`,
        `next:${prefix.at(-1)?.kind}:${kind}`,
      ];
      if ("promotion" in action && action.promotion) features.push(`promotion:${action.promotion}`);
      if (prefix.some(a => "to" in a && a.to === from)) features.push("fromPreviousDestination");
      for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) {
        if ((!x && !y) || file + x < 0 || file + x > 7 || rank + y < 0 || rank + y > 7) continue;
        features.push(`neighbor:${x}:${y}:${board[dst + 8 * x + y]}`);
      }
      rows.push({ action, features: context.concat(features.map(token)) });
    }
    return rows;
  };
}

export function* directSteps(
  observation: string, weights: Float64Array, hostileMines?: readonly Square[],
): Generator<SequenceRow[], Prefix, number[]> {
  if (!(weights instanceof Float64Array) || weights.length !== PARAMS || !weights.every(Number.isFinite))
    throw new RangeError("Invalid direct policy weights");
  const rowsFor = directContext(observation, hostileMines);
  const plan: Prefix[number][] = [];
  while (plan.length < MAX_CANDIDATE_ACTIONS) {
    const rows = rowsFor(plan);
    const scores = yield rows;
    if (scores.length !== rows.length) throw new Error("Direct policy score count mismatch");
    let best = 0;
    for (let i = 0; i < rows.length; i++) {
      if (!Number.isFinite(scores[i])) throw new Error("Invalid direct policy score");
      if (scores[i]! > scores[best]!) best = i;
    }
    const action = rows[best]!.action;
    if (!action) break;
    plan.push(action);
  }
  return plan;
}

export function planDirect(observation: string, weights: Float64Array, hostileMines?: readonly Square[]): Prefix {
  const steps = directSteps(observation, weights, hostileMines);
  let step = steps.next();
  while (!step.done) step = steps.next(sequenceForward(weights, step.value).logits);
  return step.value;
}
