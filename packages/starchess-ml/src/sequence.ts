// SPEC: _spec/ml-challenger.puml
import { decodeObservation, type Candidate } from "@chess-coach/contracts";
import { createPlanGrammar, MAX_CANDIDATE_ACTIONS, relativeSquare } from "@chess-coach/policy";
import type { Square } from "@chess-coach/starchess-core/engine";

type Action = Candidate["actions"][number];
export const HIDDEN = 12;
export const TOKENS = 2048;
export const PARAMS = (TOKENS + 1) * HIDDEN;
export const SEQUENCE_VERSION = "starchess.sequence.v1";
export type Prefix = readonly Action[];
export type SequenceRow = { action: Action | null; features: number[] };

export function token(key: string) {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
  return hash & (TOKENS - 1);
}

export function sequenceContext(observation: string) {
  const grammar = createPlanGrammar(observation);
  const { own, cells, side, turn, beliefs } = decodeObservation(observation);
  const board = new Map(cells.map(c => [c.square, c.visibility === "unknown" ? "?" : c.piece?.type ?? "-"]));
  const rank = (at: Square) => relativeSquare(at, side) % 8;
  const file = (at: Square) => at.charCodeAt(0) - 97;
  const focus = beliefs.cc.focus;
  const center = own.pieces.find(x => x.piece.type === "k")?.square ?? focus;
  const distance = (a: Square, b: Square) => Math.max(Math.abs(rank(a) - rank(b)), Math.abs(file(a) - file(b)));
  const state = ["turn" + Math.min(turn, 8), "gas" + own.gas, "bank" + Math.min(9, own.minerals),
    "hp" + own.ccLives, "pieces" + Math.min(12, own.pieces.length)].map(token);
  return (prefix: Prefix): SequenceRow[] => {
    const last = prefix.at(-1);
    const context = [...state, token("count" + prefix.length), token("last" + last?.kind), token("phase" + last?.timing)];
    const rows: SequenceRow[] = [{ action: null, features: [...context, token("STOP")] }];
    for (const action of grammar.next(prefix)) {
      const { from, timing, kind } = action;
      const to = "to" in action ? action.to : action.from;
      const promotion = "promotion" in action ? action.promotion : undefined;
      const follows = last && "to" in last && last.to === from;
      const actor = kind === "deploy" ? action.unit : follows && last.kind === "deploy" ? last.unit : board.get(from);
      const target = board.get(to);
      const advance = rank(to) - rank(from);
      const dx = file(to) - file(from);
      const features = [
        kind, timing, kind + timing, "unit" + actor, kind + actor, "target" + target,
        "from" + rank(from), "to" + rank(to), "file" + file(to), "advance" + advance,
        "dx" + dx, "home" + distance(to, center), "focus" + distance(to, focus),
        "closer" + (distance(from, focus) - distance(to, focus)), "previous" + last?.kind + kind,
        actor + "/" + rank(to), kind + ":" + dx + "/" + advance,
        "at" + relativeSquare(to, side), "src" + relativeSquare(from, side),
      ];
      if (follows || last?.from === from) features.push("combo", "combo" + last?.kind);
      if (promotion) features.push("promote", "promote" + promotion);
      if (beliefs.runners.some(g => g.possible.includes(to))) features.push("intercept");
      rows.push({ action, features: context.concat(features.map(token)) });
    }
    return rows;
  };
}

export function sequenceForward(weights: Float64Array, rows: SequenceRow[]) {
  const hidden = new Float64Array(rows.length * HIDDEN);
  const scores = rows.map(({ features }, i) => {
    const offset = i * HIDDEN;
    for (const feature of features) {
      for (let h = 0; h < HIDDEN; h++) hidden[offset + h] += weights[feature * HIDDEN + h]!;
    }
    let score = 0;
    for (let h = 0; h < HIDDEN; h++) {
      hidden[offset + h] = Math.tanh(hidden[offset + h]!);
      score += hidden[offset + h]! * weights[TOKENS * HIDDEN + h]!;
    }
    return score;
  });
  const peak = Math.max(...scores);
  const normalizer = peak + Math.log(scores.reduce((sum, score) => sum + Math.exp(score - peak), 0));
  if (!Number.isFinite(normalizer)) throw new Error("Invalid sequence logits");
  return { hidden, logits: scores, logp: scores.map(x => x - normalizer) };
}

export function sequencePlans(observation: string, weights: Float64Array, width = 24, limit = 64) {
  if (!Number.isInteger(width) || width < 1 || width > 128 || !Number.isInteger(limit) || limit < 1 || limit > 512)
    throw new RangeError("Invalid sequence limits");
  const rowsFor = sequenceContext(observation);
  type Node = { plan: Prefix; score: number };
  const descending = (a: Node, b: Node) => b.score - a.score;
  const complete: Node[] = [];
  let beam: Node[] = [{ plan: [], score: 0 }];
  for (let depth = 0; beam.length && depth <= MAX_CANDIDATE_ACTIONS; depth++) {
    const next: Node[] = [];
    for (const { plan, score } of beam) {
      const rows = rowsFor(plan);
      const { logp } = sequenceForward(weights, rows);
      rows.forEach(({ action }, i) => {
        if (action) next.push({ plan: [...plan, action], score: score + logp[i]! });
        else complete.push({ plan, score: score + logp[i]! });
      });
    }
    beam = next.sort(descending).slice(0, width);
    if (complete.length >= limit) {
      const floor = complete.sort(descending)[limit - 1]!.score;
      beam = beam.filter(x => x.score > floor);
    }
  }
  return complete.sort(descending).slice(0, limit);
}
