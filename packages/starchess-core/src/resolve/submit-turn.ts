// SPEC: _spec/packages/starchess-core/resolve.puml, _spec/packages/starchess-core/overview.puml, _spec/packages/starchess-core/submit-turn-activity.puml, _spec/packages/starchess-core/mine-contact.puml, _spec/packages/starchess-core/turn-queue-sequence.puml, _spec/apps/starchess/core/turn/turn-facade.puml, _spec/packages/starchess-core/gas-phase-vacancy.puml, _spec/engine-consolidation.puml
import type { Square } from "../model/square";

import {
  collectLegalCCChecks,
  mapToPlacement,
  placementToMap,
  type ScPiece,
} from "../board/placement";
import { energyForTurn } from "../rules/constants";
import {
  assertMineCap,
  MAX_MINES_PER_SIDE,
  minesFor,
} from "../board/mines";
import { mineContact, withoutMine } from "../board/mine-contact";
import { charonStrikeTarget, placementAfterMechaCharon } from "../rules/specials/mechaCharon";
import {
  marineSingleTarget,
} from "../rules/specials/stimStep";
import {
  applyPendingCCShots,
  resolveTurnKernel,
  type ResolvePromotion,
  type ResolveTurnResult,
  type ResolveMove,
} from "./resolve-turn";
import { getSideVision } from "../board/vision";
import { queueGasSpent } from "../scfen/codec";
import type {
  ClassicalPlan,
  PieceColor,
  ScAction,
  ScFenSnapshot,
  ScMine,
  SpecialKind,
  StarChessColor,
  StarChessPiece,
} from "../model/types";
import { classicalRewriteCoordinatesAfterB, orderGasPhase } from "../engine/planning-order";
import { gasDestination } from "../rules/specials/gasMovement";
import { matchedMarineDouble } from "../engine/native-classical";
import { assertNativeClassicalDependencies } from "../engine/queue-validation";
import { assertQueueShape } from "../scfen/codec";
import { resolveClassical } from "../engine/classical-resolution";
import type { CausalPhase, ResolutionEffects } from "../engine/causal-types";

export { orderBHeadsFirst } from "../engine/planning-order";

type NativeIdentity = ScPiece & { id: string };
type NativeIdentities = {
  units: Map<Square, NativeIdentity>;
  transfers: Map<ScAction, { actor: NativeIdentity; from: Square; to: Square }>;
  next: number;
};

export type ResolveEvent = {
  id: string;
  phase: "specialBefore" | "attack" | "move" | "specialAfter";
  color: StarChessColor;
  from?: Square;
  to?: Square;
  kind?: ScAction["kind"];
  victim?: { type: StarChessPiece; color: StarChessColor };
  /** Arriving unit destroyed on contact. */
  collider?: { type: StarChessPiece; color: StarChessColor };
  mineColor?: StarChessColor;
  /** Wake tile of a mine that chased the arriving unit to `to`. */
  chaseFrom?: Square;
  unit?: StarChessPiece;
};

export type EndScTurnResult = {
  resolved: ResolveTurnResult;
  next: ScFenSnapshot;
  ignoreAttacksOn: readonly Square[];
  events: ResolveEvent[];
  siegedThisTurn: readonly Square[];
  afterB: {
    placement: string;
    mines: ScMine[];
    siegedTanks: readonly Square[];
  };
  afterPending: {
    placement: string;
    mines: ScMine[];
    ccLives: ScFenSnapshot["ccLives"];
  };
  bMoves: ResolveMove[];
  fMoves: ResolveMove[];
  queue: readonly ScAction[];
};

export type EndScTurnOptions = {
  skipTurnStartChecks?: boolean;
};

export type BeginScTurnResult = {
  changed: boolean;
  attacks: ResolveTurnResult["attacks"];
  afterPending: EndScTurnResult["afterPending"];
  next: ScFenSnapshot;
  asResolve: EndScTurnResult | null;
};

const emptyBoard = (
  placement: string,
  ccLives: ScFenSnapshot["ccLives"],
  mines: ScMine[],
): ResolveTurnResult["afterAttack"] => ({
  placement,
  ccLives: { ...ccLives },
  mines: [...mines],
});

const visionCheckGate = (
  placement: string,
  mines: readonly ScMine[],
  siegedTanks: readonly Square[] | undefined,
) => {
  const sieged = new Set(siegedTanks ?? []);
  const tankModeFor = (s: Square) => (sieged.has(s) ? "siege" : "tank");
  const visionOpts0 = { mines: [...mines], tankModeFor };
  const visionW0 = getSideVision(placement, "w", visionOpts0);
  const visionB0 = getSideVision(placement, "b", visionOpts0);
  return (color: PieceColor, square: Square) => {
    const v = color === "w" ? visionW0 : visionB0;
    return v.litSquares.has(square) || v.revealedPieces.has(square);
  };
};

export const refillTurnGas = (snap: ScFenSnapshot): ScFenSnapshot => {
  const spent = queueGasSpent(snap.queue?.actions);
  return {
    ...snap,
    gas: {
      w: Math.max(0, snap.gasIncome.w - spent.w),
      b: Math.max(0, snap.gasIncome.b - spent.b),
    },
  };
};

export const beginScTurn = (snapshot: ScFenSnapshot): BeginScTurnResult => beginScTurnKernel(snapshot);

export const beginScTurnKernel = (snapshot: ScFenSnapshot, effects?: ResolutionEffects): BeginScTurnResult => {
  if (snapshot.phase !== "P") {
    throw new Error(`beginScTurn requires phase P (got ${snapshot.phase})`);
  }

  const minesIn = [...(snapshot.mines ?? [])];
  const isCheckVisible = visionCheckGate(
    snapshot.placement,
    minesIn,
    snapshot.siegedTanks,
  );
  const pendingApplied = applyPendingCCShots({
    placement: snapshot.placement,
    ccLives: snapshot.ccLives,
    pending: collectLegalCCChecks(snapshot.placement, {
      isTargetVisible: isCheckVisible,
    }),
    mines: minesIn,
  }, effects);

  const afterPending = {
    placement: pendingApplied.placement,
    mines: [...pendingApplied.mines],
    ccLives: { ...pendingApplied.ccLives },
  };
  const changed = pendingApplied.attacks.length > 0;
  const terminal =
    pendingApplied.ccLives.w === 0 || pendingApplied.ccLives.b === 0;
  const sieged = [...(snapshot.siegedTanks ?? [])].sort();
  const board = emptyBoard(
    afterPending.placement,
    afterPending.ccLives,
    afterPending.mines,
  );

  const next: ScFenSnapshot = {
    placement: afterPending.placement,
    turn: terminal ? snapshot.turn + 1 : snapshot.turn,
    ccLives: { ...afterPending.ccLives },
    phase: terminal ? "O" : "P",
    gas: { w: snapshot.gasIncome.w, b: snapshot.gasIncome.b },
    gasIncome: snapshot.gasIncome,
    queue: { actions: [] },
    ...(afterPending.mines.length ? { mines: afterPending.mines } : {}),
    ...(sieged.length ? { siegedTanks: sieged } : {}),
  };

  if (!changed) {
    const { specialsUsed: _cleared, ...rest } = snapshot;
    return {
      changed: false,
      attacks: [],
      afterPending: {
        placement: snapshot.placement,
        mines: minesIn,
        ccLives: { ...snapshot.ccLives },
      },
      next: refillTurnGas({
        ...rest,
        queue: snapshot.queue ?? { actions: [] },
      }),
      asResolve: null,
    };
  }

  const events: ResolveEvent[] = pendingApplied.attacks.map((atk, i) => ({
    id: `ev-begin-${i}`,
    phase: "attack" as const,
    color: atk.color,
    from: atk.from,
    to: atk.to,
  }));

  const asResolve: EndScTurnResult = {
    resolved: {
      attacks: [...pendingApplied.attacks],
      afterAttack: board,
      moves: [],
      afterMove: board,
      pathRevealAttacks: [],
      afterAll: board,
      mineTriggers: [],
      pathRevealMineTriggers: [],
      moveCollisions: [],
      promotions: [],
      pendingCCShotsArmed: [],
    },
    next,
    ignoreAttacksOn: [],
    events,
    siegedThisTurn: [],
    afterB: {
      placement: afterPending.placement,
      mines: afterPending.mines,
      siegedTanks: sieged,
    },
    afterPending,
    bMoves: [],
    fMoves: [],
    queue: [],
  };

  return {
    changed: true,
    attacks: [...pendingApplied.attacks],
    afterPending,
    next,
    asResolve,
  };
};

const byTiming = (actions: readonly ScAction[], timing: "B" | "C" | "F") =>
  actions
    .filter((a) => a.timing === timing)
    .slice()
    .sort((a, b) => {
      if (a.color !== b.color) return a.color === "w" ? -1 : 1;
      return a.seq - b.seq;
    });

const relocate = (placement: string, from: Square, to: Square, identities?: NativeIdentities, source?: ScAction, effects?: ResolutionEffects): string => {
  const map = placementToMap(placement);
  const piece = map.get(from);
  effects?.bindBoard(map);
  if (!piece) return placement;
  effects?.group(source?.timing === "F" ? "F" : "B", () => {
    const occupant = map.get(to);
    if (occupant && occupant !== piece) effects.destroy(occupant, source?.seq ?? null);
    effects.move(piece, from, to, source?.seq ?? null);
  });
  map.delete(from);
  map.set(to, piece);
  if (identities) {
    const identity = identities.units.get(from);
    identities.units.delete(from);
    identities.units.delete(to);
    if (identity) {
      identities.units.set(to, identity);
      if (source) identities.transfers.set(source, { actor: { ...identity }, from, to });
    }
  }
  return mapToPlacement(map);
};

const placeUnit = (placement: string, at: Square, piece: ScPiece): string => {
  const map = placementToMap(placement);
  map.set(at, piece);
  return mapToPlacement(map);
};

type ArrivalMine = {
  placement: string;
  mines: ScMine[];
  victim?: { type: StarChessPiece; color: StarChessColor };
  mineColor?: StarChessColor;
  chaseFrom?: Square;
};

/**
 * `squares` is the arriving unit's walk this turn in order — the last entry is
 * the tile it comes to rest on. A marine mid-Extra-Step passes its previous hop
 * so a mine woken there chases it here instead of stopping it short.
 */
const applyArrivalMine = (
  placement: string,
  mines: ScMine[],
  squares: readonly Square[],
  color: StarChessColor,
  arriving: ScPiece,
  identities?: NativeIdentities,
  effects?: ResolutionEffects,
  phase: CausalPhase = "B",
  seq: number | null = null,
): ArrivalMine => {
  const hit = mineContact({
    mines,
    color,
    piece: arriving.type,
    squares,
    mode: "arrive",
  });
  if (hit.kind !== "detonated") return { placement, mines };
  const board = placementToMap(placement);
  effects?.bindBoard(board);
  effects?.group(phase, () => {
    const victim = board.get(hit.at);
    if (victim) effects.destroy(victim, seq);
    effects.mineContact(hit, seq, mines);
  });
  board.delete(hit.at);
  identities?.units.delete(hit.at);
  return {
    placement: mapToPlacement(board),
    mines: withoutMine(mines, hit),
    victim: { type: arriving.type, color: arriving.color },
    mineColor: hit.mineColor,
    ...(hit.chaseFrom ? { chaseFrom: hit.chaseFrom } : {}),
  };
};

const applySpecial = (
  placement: string,
  mines: ScMine[],
  action: Extract<ScAction, { timing: "B" | "F" }>,
  ignoreAttacksOn: Square[],
  volleys: Partial<Record<"B" | "F", Map<Square, ScPiece>>>,
  sieged: Set<Square>,
  identities?: NativeIdentities,
  effects?: ResolutionEffects,
): {
  placement: string;
  mines: ScMine[];
  victim?: { type: StarChessPiece; color: StarChessColor };
  collider?: { type: StarChessPiece; color: StarChessColor };
  mineColor?: StarChessColor;
} => {
  const kind = action.kind as SpecialKind;
  switch (kind) {
    case "charonMissiles": {
      if (!action.to) return { placement, mines };
      // Fire-and-forget: paid gas resolves from the queued square even when
      // the Mecha is gone. Kill iff the aim is the first ship on its ray for
      // the action's side; anything else fizzles off-board. The event still
      // logs so the timeline plays the volley / fizzle.
      const board = placementToMap(placement);
      const aimBoard = volleys[action.timing] ??= board;
      const kill = charonStrikeTarget(aimBoard, action.from, action.to, action.color);
      if (!kill || !board.has(kill)) return { placement, mines };
      const victim = board.get(kill)!;
      effects?.bindBoard(board);
      effects?.group(action.timing, () => effects.destroy(victim, action.seq));
      identities?.units.delete(kill);
      return {
        placement: placementAfterMechaCharon(placement, kill),
        mines,
        victim: { type: victim.type, color: victim.color },
      };
    }
    case "tacticalJump": {
      if (!action.to) return { placement, mines };
      ignoreAttacksOn.push(action.from);
      const board = placementToMap(placement);
      const hull = board.get(action.from);
      effects?.bindBoard(board);
      if (hull?.type !== "q" || hull.color !== action.color) return { placement, mines };
      const occupant = board.get(action.to);
      if (occupant && occupant.color === action.color) return { placement, mines };
      if (occupant && occupant.type !== "k") {
        effects?.group(action.timing, () => { effects.destroy(occupant, action.seq); effects.destroy(hull, action.seq); });
        sieged.delete(action.to);
        // Jump collision: ship and occupant meet on the landing square —
        // both die, neither survives onto it.
        board.delete(action.from);
        board.delete(action.to);
        identities?.units.delete(action.from);
        identities?.units.delete(action.to);
        return {
          placement: mapToPlacement(board),
          mines,
          victim: { type: occupant.type, color: occupant.color },
          collider: { type: hull.type, color: hull.color },
        };
      }
      if (occupant) {
        effects?.group(action.timing, () => effects.destroy(hull, action.seq));
        // A Command Center takes the jumper: the ship dies on its square.
        board.delete(action.from);
        identities?.units.delete(action.from);
        return {
          placement: mapToPlacement(board),
          mines,
          victim: { type: hull.type, color: hull.color },
        };
      }
      const landed = relocate(placement, action.from, action.to, identities, action, effects);
      return applyArrivalMine(landed, mines, [action.to], action.color, hull, identities, effects, action.timing, action.seq);
    }
    case "stimStep": {
      if (!action.to) return { placement, mines };
      const marine = placementToMap(placement).get(action.from);
      const stepped = relocate(placement, action.from, action.to, identities, action, effects);
      if (!marine) return { placement: stepped, mines };
      return applyArrivalMine(stepped, mines, [action.to], action.color, marine, identities, effects, action.timing, action.seq);
    }
    case "deploy": {
      if (!action.to || !action.unit) return { placement, mines };
      const board = placementToMap(placement), occupant = board.get(action.to);
      effects?.bindBoard(board);
      // Command Centers are never crushable (validation rejects them); defense in depth
      // so a bypassed queue can never delete a Command Center via deploy.
      if (occupant?.type === "k") {
        throw new Error(`spawn cannot crush Command Center on ${action.to}`);
      }
      const deployed = { type: action.unit, color: action.color };
      effects?.group(action.timing, () => {
        if (occupant) effects.destroy(occupant, action.seq);
        const id = effects.create(deployed, action.to!, action.seq);
        effects.disposition(action.seq, id);
      });
      const landed = placeUnit(placement, action.to, deployed);
      if (identities) identities.units.set(action.to, { ...deployed, id: `u:${identities.next++}` });
      // Deploy over ally or enemy non-ccs — victim shows death, deployed survives
      const crush = occupant
        ? { victim: { type: occupant.type, color: occupant.color } }
        : {};
      const blast = applyArrivalMine(landed, mines, [action.to], action.color, deployed, identities, effects, action.timing, action.seq);
      if (blast.mineColor) {
        return {
          placement: blast.placement,
          mines: blast.mines,
          mineColor: blast.mineColor,
          ...crush,
        };
      }
      return { placement: landed, mines, ...crush };
    }
    case "spiderMine": {
      const at = action.to ?? action.from;
      const next = [...mines, { color: action.color, at }];
      assertMineCap(next, action.color);
      effects?.group(action.timing, () => effects.mineCreate(next[next.length - 1]!, action.seq));
      return { placement, mines: next };
    }
    case "siegeMode":
      return { placement, mines };
    default:
      return { placement, mines };
  }
};

const toggleTankSiege = (
  placement: string,
  sieged: Set<Square>,
  color: PieceColor,
  at: Square,
  effects?: ResolutionEffects,
  phase: "B" | "F" = "B",
  seq = 0,
): boolean => {
  const board = placementToMap(placement), actor = board.get(at);
  effects?.bindBoard(board);
  if (!actor || actor.color !== color || actor.type !== "r") return false;
  if (sieged.has(at)) sieged.delete(at);
  else sieged.add(at);
  effects?.group(phase, () => effects.mode(actor, sieged.has(at) ? "siege" : "tank", seq));
  return true;
};

const classicalFor = (
  actions: readonly ScAction[],
  color: PieceColor,
): ClassicalPlan | null => {
  const c = actions.find((a) => a.timing === "C" && a.color === color);
  if (!c || c.timing !== "C") return null;
  return {
    color,
    from: c.from,
    to: c.to,
    ...(c.promotion ? { promotion: c.promotion } : {}),
  };
};

/** The queued Extra Step on this marine, if the queue holds one. */
const extraStepFor = (
  actions: readonly ScAction[],
  color: PieceColor,
  timing: "B" | "F",
  at: Square,
): Extract<ScAction, { timing: "B" | "F" }> | undefined =>
  actions.find(
    (a): a is Extract<ScAction, { timing: "B" | "F" }> =>
      a.timing === timing &&
      a.kind === "stimStep" &&
      a.color === color &&
      (timing === "B" ? a.to === at : a.from === at),
  );

/**
 * Tag a classical plan with the Extra Step legs that share its walk, so the
 * mine table sees one walk instead of two independent arrivals.
 *
 * Gas-then-move is read off the *rewrite*, never re-derived: a `B` gas step
 * whose `to` is the rewritten plan's `from` is the leg that put the marine
 * there (`rewriteClassicalAfterB` is the sole owner of that pairing).
 */
const withExtraStepLegs = (
  plan: ClassicalPlan | null,
  actions: readonly ScAction[],
): ClassicalPlan | null => {
  if (!plan) return plan;
  const before = extraStepFor(actions, plan.color, "B", plan.from);
  const after = extraStepFor(actions, plan.color, "F", plan.from);
  const to = after ? marineSingleTarget(plan.to, plan.color) : null;
  return {
    ...plan,
    ...(before ? { extraStepFrom: plan.from } : {}),
    ...(to ? { extraStepTo: to } : {}),
  };
};

const classicalTravel = (resolved: ResolveTurnResult): ResolveMove[] => {
  const moves = [...resolved.moves];
  for (const hit of resolved.pathRevealAttacks) {
    if ((hit.kind !== "capture" && hit.kind !== "ccShot") || !hit.pathRevealFrom) continue;
    const to = hit.kind === "ccShot" ? hit.stopAt : hit.to;
    if (to) moves.push({ color: hit.color, piece: hit.piece, from: hit.pathRevealFrom, to });
  }
  return moves;
};

const collectSpecialsUsed = (
  actions: readonly ScAction[],
  classicalMoves: readonly ResolveMove[],
  finalPlacement: string,
  bMoves: readonly ResolveMove[],
  fMoves: readonly { from: Square; to: Square }[],
  promotions: readonly ResolvePromotion[] = [],
  warped: readonly { from: Square; to: Square }[] = [],
  fWarped: readonly { from: Square; to: Square }[] = [],
): Square[] => {
  const used = new Map<Square, PieceColor>();
  for (const a of actions) {
    if (a.timing === "B" || a.timing === "F") used.set(a.from, a.color);
  }
  const migrate = (moves: readonly { from: Square; to: Square }[]) => {
    const marked = moves.map(m => used.get(m.from));
    for (const m of moves) used.delete(m.from);
    for (const [i, m] of moves.entries()) {
      const color = marked[i];
      if (color) used.set(m.to, color);
      else used.delete(m.to);
    }
  };
  const promotedBeforeMove = (p: ResolvePromotion) =>
    bMoves.some(m => m.color === p.color && m.from === p.from && m.to === p.at);
  migrate([...bMoves, ...warped]);
  for (const a of actions) if (a.timing === "B" && a.kind === "deploy" && a.to) used.delete(a.to);
  for (const p of promotions) if (promotedBeforeMove(p)) used.delete(p.at);
  migrate(classicalMoves);
  migrate([...fMoves, ...fWarped]);
  for (const a of actions) if (a.timing === "F" && a.kind === "deploy" && a.to) used.delete(a.to);
  for (const p of promotions) if (!promotedBeforeMove(p)) used.delete(p.at);
  const map = placementToMap(finalPlacement);
  return [...used.keys()].filter(sq => map.get(sq)?.color === used.get(sq)).sort();
};

export const rewriteClassicalAfterB = (
  actions: readonly ScAction[],
  placement: string | ReadonlyMap<Square, ScPiece>,
): ScAction[] => {
  const occupied = typeof placement === "string" ? placementToMap(placement) : placement;
  const out = actions.map((a) => ({ ...a }));
  for (let i = 0; i < out.length; i += 1) {
    const c = out[i]!;
    if (c.timing !== "C") continue;
    const b = out.find(
      (a) =>
        a.timing === "B" &&
        a.color === c.color &&
        a.from === c.from &&
        a.to &&
        (a.kind === "stimStep" || a.kind === "tacticalJump"),
    );
    if (!b || !b.to) continue;

    const coordinates = classicalRewriteCoordinatesAfterB(out, c);
    if (!coordinates || (b.kind === "stimStep" && occupied.has(coordinates.to))) continue;
    out[i] = { ...c, ...coordinates };
  }
  return out;
};

const eventFor = (
  phase: ResolveEvent["phase"],
  action: ScAction,
  id: string,
): ResolveEvent => ({
  id,
  phase,
  color: action.color,
  from: action.from,
  to: action.timing === "C" || action.to ? (action as { to?: Square }).to : undefined,
  kind: action.kind,
});

export const endScTurn = (
  snapshot: ScFenSnapshot,
  opts?: EndScTurnOptions,
): EndScTurnResult => endScTurnKernel(snapshot, opts);

export const endScTurnKernel = (
  snapshot: ScFenSnapshot, opts?: EndScTurnOptions, effects?: ResolutionEffects, nativeClassical = false,
): EndScTurnResult => {
  if (snapshot.phase !== "P") {
    throw new Error(`endScTurn requires phase P (got ${snapshot.phase})`);
  }

  const skipChecks = opts?.skipTurnStartChecks === true;
  const actions = snapshot.queue?.actions ?? [];
  if (nativeClassical) {
    assertQueueShape(actions);
    assertNativeClassicalDependencies(snapshot, actions);
  }
  const events: ResolveEvent[] = [];
  const volleys: Partial<Record<"B" | "F", Map<Square, ScPiece>>> = {};
  const ignoreAttacksOn: Square[] = [];
  let placement = snapshot.placement;
  let mines: ScMine[] = [...(snapshot.mines ?? [])];
  let eventSeq = 0;
  const siegedThisTurn: Square[] = [];
  const sieged = new Set(snapshot.siegedTanks ?? []);
  const noBirth = (requested: readonly ScAction[]): void => {
    for (const action of requested) if (action.kind === "deploy") effects?.group(action.timing, () => effects.disposition(action.seq, null));
  };
  const bMoves: ResolveMove[] = [];
  const fMoves: ResolveMove[] = [];
  const warped: { from: Square; to: Square }[] = [];
  const fWarped: { from: Square; to: Square }[] = [];
  const gasPromotions: ResolvePromotion[] = [];

  const log = {
    shot: (a: { color: PieceColor; from: Square; to: Square }) =>
      events.push({
        id: `ev-${eventSeq++}`,
        phase: "attack",
        color: a.color,
        from: a.from,
        to: a.to,
      }),
    step: (m: { color: PieceColor; from: Square; to: Square }) =>
      events.push({
        id: `ev-${eventSeq++}`,
        phase: "move",
        color: m.color,
        from: m.from,
        to: m.to,
      }),
    special: (
      phase: ResolveEvent["phase"],
      action: ScAction,
      extra: Partial<ResolveEvent> = {},
    ) =>
      events.push({
        ...eventFor(phase, action, `ev-${eventSeq++}`),
        ...extra,
      }),
  };

  const finish = (args: {
    resolved: ResolveTurnResult;
    afterB: EndScTurnResult["afterB"];
    bMoves?: ResolveMove[];
    fMoves?: ResolveMove[];
    queue?: readonly ScAction[];
    specialsUsed?: readonly Square[];
  }): EndScTurnResult => {
    const nextTurn = snapshot.turn + 1;
    const income = energyForTurn(Math.max(1, nextTurn));
    const siegedTanks = [...sieged].sort();
    const terminal = ccLives.w === 0 || ccLives.b === 0;
    return {
      resolved: args.resolved,
      next: {
        placement,
        turn: nextTurn,
        ccLives: { ...ccLives },
        phase: terminal ? "O" : "P",
        gas: { w: 0, b: 0 },
        gasIncome: { w: income, b: income },
        queue: { actions: [] },
        ...(mines.length ? { mines } : {}),
        ...(siegedTanks.length ? { siegedTanks } : {}),
        ...(args.specialsUsed?.length
          ? { specialsUsed: [...args.specialsUsed] }
          : {}),
      },
      ignoreAttacksOn,
      events,
      siegedThisTurn,
      afterB: args.afterB,
      afterPending,
      bMoves: args.bMoves ?? [],
      fMoves: args.fMoves ?? [],
      queue: args.queue ?? [],
    };
  };

  const tankModeFor = (sq: Square) => (sieged.has(sq) ? "siege" : "tank");
  const visionOpts0 = { mines, tankModeFor };
  const visionW0 = getSideVision(placement, "w", visionOpts0);
  const visionB0 = getSideVision(placement, "b", visionOpts0);
  const isCheckVisible = (color: PieceColor, square: Square) => {
    const v = color === "w" ? visionW0 : visionB0;
    return v.litSquares.has(square) || v.revealedPieces.has(square);
  };

  const pendingApplied = skipChecks
    ? {
        placement,
        mines,
        ccLives: { ...snapshot.ccLives },
        attacks: [] as ReturnType<typeof applyPendingCCShots>["attacks"],
      }
    : applyPendingCCShots({
        placement,
        ccLives: snapshot.ccLives,
        pending: collectLegalCCChecks(placement, {
          isTargetVisible: isCheckVisible,
        }),
        mines,
      }, effects);
  placement = pendingApplied.placement;
  mines = pendingApplied.mines;
  let ccLives = pendingApplied.ccLives;
  const afterPending = {
    placement,
    mines: [...mines],
    ccLives: { ...ccLives },
  };
  for (const atk of pendingApplied.attacks) log.shot(atk);

  if (ccLives.w === 0 || ccLives.b === 0) {
    noBirth(actions);
    const terminalBoard = {
      placement,
      ccLives: { ...ccLives },
      mines: [...mines],
    };
    return finish({
      resolved: {
        attacks: [...pendingApplied.attacks],
        afterAttack: terminalBoard,
        moves: [],
        afterMove: terminalBoard,
        pathRevealAttacks: [],
        afterAll: terminalBoard,
        mineTriggers: [],
        pathRevealMineTriggers: [],
        moveCollisions: [],
        promotions: [],
        pendingCCShotsArmed: [],
      },
      afterB: {
        placement,
        mines: [...mines],
        siegedTanks: [...sieged].sort(),
      },
    });
  }

  /** B events pending the classical rewrite. */
  type BeforeEvent = { action: ScAction; extra: Partial<ResolveEvent> };
  const identities: NativeIdentities = { units: new Map(), transfers: new Map(), next: 0 };
  for (const [at, piece] of placementToMap(placement)) identities.units.set(at, { ...piece, id: `u:${identities.next++}` });
  const siegeActors = new Map<ScAction, NativeIdentity>();
  for (const action of actions) {
    if (action.timing !== "F" || action.kind !== "siegeMode") continue;
    const tank = identities.units.get(action.from);
    if (tank?.type === "r" && tank.color === action.color) siegeActors.set(action, tank);
  }
  const extrasBySeq = new Map<number, BeforeEvent>();
  const collidedDrops = new Set<ScAction>();
  const collideDeployments = (
    drop: Extract<ScAction, { timing: "B" | "F" }>,
    phase: readonly ScAction[],
    origin = (action: ScAction) => action.from,
  ): boolean => {
    if (collidedDrops.has(drop)) return true;
    const at = drop.to;
    if (!at || !drop.unit) return false;
    sieged.delete(at);
    const other = phase.find(action => action.kind === "deploy" && action.color !== drop.color && action.to === at);
    if (other?.kind !== "deploy" || !other.unit) return false;
    const board = placementToMap(placement);
    const occupant = board.get(at);
    if (occupant?.type === "k") throw new Error(`spawn cannot crush Command Center on ${at}`);
    const crusher = occupant?.color === drop.color ? other : drop;
    effects?.bindBoard(board);
    effects?.group(drop.timing, () => {
      if (occupant) effects.destroy(occupant, crusher.seq);
      effects.collideDeployments(drop.seq, other.seq);
    });
    board.delete(at);
    identities.units.delete(at);
    placement = mapToPlacement(board);
    for (const action of [drop, other]) {
      collidedDrops.add(action);
      const extra = { unit: action.unit!, collider: { type: action.unit!, color: action.color },
        ...(occupant && action === crusher ? { victim: occupant } : {}) };
      if (action.timing === "B") extrasBySeq.set(action.seq, { action, extra });
      else log.special("specialAfter", { ...action, from: origin(action) }, extra);
    }
    return true;
  };
  const collided = new Set<ScAction>();
  const collideGasMoves = (
    step: Extract<ScAction, { timing: "B" | "F" }>,
    from: Square,
    to: Square,
    phase: readonly ScAction[],
    origin = (action: ScAction) => action.from,
  ): boolean => {
    const other = phase.find(action => action.color !== step.color && !collided.has(action) &&
      gasDestination(action, origin(action)) === to);
    if (!other) return false;
    const otherFrom = origin(other);
    const board = placementToMap(placement);
    const first = board.get(from), second = board.get(otherFrom);
    const twoJumps = step.kind === "tacticalJump" && other.kind === "tacticalJump";
    if ((!twoJumps && board.has(to)) || first?.color !== step.color || second?.color !== other.color ||
        first.type !== (step.kind === "stimStep" ? "p" : "q") ||
        second.type !== (other.kind === "stimStep" ? "p" : "q")) return false;
    effects?.bindBoard(board);
    effects?.group(step.timing, () => {
      effects.destroy(first, other.seq);
      effects.destroy(second, step.seq);
    });
    for (const [action, at, victim] of [[step, from, first], [other, otherFrom, second]] as const) {
      collided.add(action);
      board.delete(at);
      if (action.kind === "stimStep") {
        const moves = action.timing === "B" ? bMoves : fMoves;
        moves.push({ piece: "p", color: action.color, from: at, to });
      } else {
        ignoreAttacksOn.push(at);
      }
      const extra = { victim };
      if (action.timing === "B") {
        identities.units.delete(at);
        extrasBySeq.set(action.seq, { action, extra });
      } else {
        log.special("specialAfter", { ...action, from: at, to }, extra);
      }
    }
    placement = mapToPlacement(board);
    return true;
  };
  /** Marines mid-Extra-Step: their mine waits for the classical leg to land. */
  const heldExtraSteps: {
    at: Square;
    action: Extract<ScAction, { timing: "B" | "F" }>;
    event: BeforeEvent;
  }[] = [];

  /** Last-rank gas step promotes only if the marine survived the arrival. */
  const applyGasPromotion = (
    a: Extract<ScAction, { timing: "B" | "F" }>,
    at: Square,
    survived: boolean,
  ) => {
    const lastRank = a.color === "w" ? 8 : 1;
    if (!survived || Number(at[1]) !== lastRank || !a.promotion) return;
    const board = placementToMap(placement), current = board.get(at);
    effects?.bindBoard(board);
    if (!current || current.type !== "p" || current.color !== a.color) return;
    effects?.group(a.timing, () => effects.transform(current, a.promotion!, a.seq));
    placement = placeUnit(placement, at, { type: a.promotion, color: a.color });
    const identity = identities.units.get(at);
    if (identity) identities.units.set(at, { ...identity, type: a.promotion });
    gasPromotions.push({ color: a.color, from: a.from, at, unit: a.promotion });
  };

  const before = byTiming(actions, "B");
  const orderedB = orderGasPhase(before);
  for (const a of orderedB) {
    if (a.timing !== "B" || collided.has(a)) continue;
    if (a.kind === "deploy" && collideDeployments(a, orderedB)) continue;
    if (a.kind === "stimStep" || a.kind === "tacticalJump") {
      const actor = identities.units.get(a.from);
      if (actor?.color !== a.color || actor.type !== (a.kind === "stimStep" ? "p" : "q")) continue;
      if (a.to && collideGasMoves(a, a.from, a.to, orderedB)) continue;
    }
    if (a.kind === "siegeMode") {
      if (toggleTankSiege(placement, sieged, a.color, a.from, effects, "B", a.seq)) {
        siegedThisTurn.push(a.from);
        extrasBySeq.set(a.seq, { action: a, extra: {} });
      }
      continue;
    }
    const allyBlocked =
      (a.kind === "stimStep" || a.kind === "tacticalJump") &&
      !!a.to &&
      (() => {
        const dest = placementToMap(placement).get(a.to!);
        return !!dest && dest.color === a.color;
      })();
    const held =
      !allyBlocked &&
      a.kind === "stimStep" &&
      !!a.to &&
      actions.some(
        (c) => c.timing === "C" && c.color === a.color && c.from === a.from,
      );
    const applied = allyBlocked
      ? { placement, mines }
      : held
        ? { placement: relocate(placement, a.from, a.to!, identities, a, effects), mines }
        : applySpecial(placement, mines, a, ignoreAttacksOn, volleys, sieged, identities, effects);
    const event: BeforeEvent = { action: a, extra: {} };
    const relocated = applied.placement !== placement;
    const stepped =
      !allyBlocked &&
      a.kind === "stimStep" &&
      !!a.to &&
      relocated;
    placement = applied.placement;
    mines = applied.mines;
    if (!allyBlocked && a.kind === "tacticalJump" && !!a.to && relocated) {
      warped.push({ from: a.from, to: a.to });
    }
    if (stepped) {
      bMoves.push({ piece: "p", color: a.color, from: a.from, to: a.to! });
      if (held) {
        heldExtraSteps.push({ at: a.to!, action: a, event });
      } else {
        applyGasPromotion(a, a.to!, !applied.mineColor);
      }
    }
    event.extra = {
      ...(a.kind === "deploy" && a.unit ? { unit: a.unit } : {}),
      ...(applied.victim ? { victim: applied.victim } : {}),
      ...(applied.collider ? { collider: applied.collider } : {}),
      ...(applied.mineColor ? { mineColor: applied.mineColor } : {}),
    };
    extrasBySeq.set(a.seq, event);
  }

  // The rewrite is the authority on whether a held gas step hands its walk on;
  // it only reads occupancy of the *continuation* tile, which no held blast can
  // change, so asking it before the blast lands is exact rather than a guess.
  const lostSteps = [...collided];
  for (const [action, transfer] of identities.transfers) {
    if (identities.units.get(transfer.to)?.id !== transfer.actor.id) lostSteps.push(action);
  }
  const surviving = lostSteps.length ? actions.filter(a =>
    a.timing !== "C" || !classicalRewriteCoordinatesAfterB(lostSteps, a)) : actions;
  const actionsAfterB = rewriteClassicalAfterB(surviving, placement);
  for (const step of heldExtraSteps) {
    const { at, action } = step;
    if (lostSteps.includes(action)) continue;
    const continues = actionsAfterB.some(
      (c) => c.timing === "C" && c.color === action.color && c.from === at,
    );
    if (continues) continue;
    const marine = placementToMap(placement).get(at);
    if (!marine) continue;
    const blast = applyArrivalMine(placement, mines, [at], action.color, marine, identities, effects, "B", action.seq);
    placement = blast.placement;
    mines = blast.mines;
    step.event.extra = {
      ...step.event.extra,
      ...(blast.victim ? { victim: blast.victim } : {}),
      ...(blast.mineColor ? { mineColor: blast.mineColor } : {}),
    };
    applyGasPromotion(action, at, !blast.mineColor);
  }
  for (const a of orderedB) {
    const event = extrasBySeq.get(a.seq);
    if (event) log.special("specialBefore", event.action, event.extra);
  }

  const afterB = {
    placement,
    mines: [...mines],
    siegedTanks: [...sieged].sort() as Square[],
  };

  const visionOpts = { mines, tankModeFor };
  const visionW = getSideVision(placement, "w", visionOpts);
  const visionB = getSideVision(placement, "b", visionOpts);
  const isTargetVisible = (color: PieceColor, square: Square) => {
    const v = color === "w" ? visionW : visionB;
    return v.litSquares.has(square) || v.revealedPieces.has(square);
  };

  {
    const boardAfterB = placementToMap(placement);
    for (const a of actionsAfterB) {
      if (a.timing !== "C") continue;
      const piece = boardAfterB.get(a.from);
      if (!piece || piece.type !== "p" || piece.color !== a.color) continue;
      const lastRank = a.color === "w" ? 8 : 1;
      if (Number(a.to[1]) === lastRank && !a.promotion) {
        throw new Error(
          `endScTurn: classical last-rank ${a.from}→${a.to} needs promotion`,
        );
      }
    }
  }
  const white = withExtraStepLegs(classicalFor(actionsAfterB, "w"), actions);
  const black = withExtraStepLegs(classicalFor(actionsAfterB, "b"), actions);
  const nativeDoubles = { w: false, b: false };
  for (const action of actions) {
    if (action.timing !== "C") continue;
    const selected = actionsAfterB.find((value): value is Extract<ScAction, { timing: "C" }> => value.timing === "C" && value.color === action.color && value.seq === action.seq);
    const matched = actions.find(value => value.timing === "B" && value.color === action.color && value.from === action.from && value.to &&
      (value.kind === "stimStep" || value.kind === "tacticalJump"));
    if (selected && matchedMarineDouble(actions, action, selected, identities.units.get(selected.from), matched ? identities.transfers.get(matched) : undefined)) nativeDoubles[action.color] = true;
  }
  const classicalInput = {
    placement,
    ccLives,
    white,
    black,
    ignoreAttacksOn,
    mines,
    isTargetVisible,
    pathVisionOpts: { mines, tankModeFor },
    siegedTanks: afterB.siegedTanks,
  };
  const sources = {
    w: actions.find(action => action.timing === "C" && action.color === "w")?.seq ?? null,
    b: actions.find(action => action.timing === "C" && action.color === "b")?.seq ?? null,
  };
  const classical = nativeClassical
    ? resolveClassical(classicalInput, nativeDoubles, effects, sources)
    : resolveTurnKernel(classicalInput, effects, sources);

  let resolved: ResolveTurnResult = {
    ...classical,
    attacks: [...pendingApplied.attacks, ...classical.attacks],
    promotions: [...gasPromotions, ...classical.promotions],
  };

  for (const atk of classical.attacks) log.shot(atk);
  for (const mv of resolved.moves) log.step(mv);
  for (const blast of resolved.mineTriggers) log.step(blast);
  for (const hit of resolved.moveCollisions) log.step(hit);
  for (const atk of resolved.pathRevealAttacks) log.shot(atk);

  placement = resolved.afterAll.placement;
  mines = resolved.afterAll.mines;
  ccLives = resolved.afterAll.ccLives;

  const boardAfterMove = placementToMap(placement);
  const classicalMoves = classicalTravel(resolved);
  const replacedInC = (at: Square, origin: Square) => classicalMoves.some(m => m.to === at && m.from !== origin);
  for (const sq of sieged) {
    if (boardAfterMove.get(sq)?.type !== "r" || replacedInC(sq, sq)) sieged.delete(sq);
  }

  if (ccLives.w === 0 || ccLives.b === 0) {
    noBirth(byTiming(actions, "F"));
    return finish({ resolved, afterB, bMoves, queue: [...actions] });
  }

  const phaseOrigin = (a: ScAction): Square => {
    const ownMove = classicalMoves.find(m => m.color === a.color && m.from === a.from);
    return ownMove && boardAfterMove.get(ownMove.to)?.color === a.color ? ownMove.to : a.from;
  };
  const orderedF = orderGasPhase(byTiming(actions, "F"), phaseOrigin);
  const occupiedAtContact = new Set<Square>();
  for (const a of orderedF) {
    if (a.timing !== "F" || collided.has(a)) continue;
    const boardAfter = placementToMap(placement);
    const at = phaseOrigin(a);
    const actor = boardAfter.get(at);
    // Fire-and-forget Charon resolves from the queued square even with no
    // live Mecha; every other F special needs its actor.
    if ((!actor || actor.color !== a.color) && a.kind !== "charonMissiles") { noBirth([a]); continue; }
    if (a.kind === "deploy" && collideDeployments(a, orderedF, phaseOrigin)) continue;

    const rewritten: ScAction =
      a.kind === "spiderMine"
        ? { ...a, from: at, to: at }
        : { ...a, from: at };

    if (a.kind === "siegeMode") {
      const tank = siegeActors.get(a);
      if (!tank || identities.units.get(a.from) !== tank || replacedInC(at, a.from) || fMoves.some(m => m.to === at)) continue;
      if (toggleTankSiege(placement, sieged, a.color, at, effects, "F", a.seq)) {
        siegedThisTurn.push(at);
        log.special("specialAfter", rewritten);
      }
      continue;
    }

    const landing = gasDestination(a, at);
    if (landing) {
      if (collideGasMoves(a, at, landing, orderedF, phaseOrigin)) continue;
      const occupant = boardAfter.get(landing);
      if (occupant) {
        occupiedAtContact.add(landing);
        if (a.kind === "tacticalJump" && occupant.color === a.color) continue;
      }
    }
    if (a.kind === "stimStep") {
      if (!actor || actor.type !== "p") continue;
      const to = landing;
      if (!to || occupiedAtContact.has(to)) {
        // The Extra Step never lands, so `at` *is* the destination: a mine the
        // classical leg held back for this hop has to fire here instead.
        const held = applyArrivalMine(placement, mines, [at], a.color, actor, undefined, effects, "F", a.seq);
        placement = held.placement;
        mines = held.mines;
        if (held.mineColor) {
          log.special("specialAfter", { ...rewritten, to: at }, {
            ...(held.victim ? { victim: held.victim } : {}),
            mineColor: held.mineColor,
          });
        }
        continue;
      }
      const stepped = applyArrivalMine(
        relocate(placement, at, to, undefined, a, effects),
        mines,
        [at, to],
        a.color,
        actor,
        undefined, effects, "F", a.seq,
      );
      placement = stepped.placement;
      mines = stepped.mines;
      fMoves.push({ piece: "p", color: a.color, from: at, to });
      const lastRank = a.color === "w" ? 8 : 1;
      if (Number(to[1]) === lastRank && a.promotion && !stepped.mineColor) {
        if (effects) {
          const current = placementToMap(placement);
          effects.bindBoard(current);
          effects.group("F", () => effects.transform(current.get(to)!, a.promotion!, a.seq));
        }
        placement = placeUnit(placement, to, {
          type: a.promotion,
          color: a.color,
        });
        gasPromotions.push({
          color: a.color,
          from: a.from,
          at: to,
          unit: a.promotion,
        });
      }
      log.special("specialAfter", { ...rewritten, to }, {
        ...(stepped.victim ? { victim: stepped.victim } : {}),
        ...(stepped.mineColor ? { mineColor: stepped.mineColor } : {}),
        ...(stepped.chaseFrom ? { chaseFrom: stepped.chaseFrom } : {}),
      });
      continue;
    }

    const applied = applySpecial(placement, mines, rewritten, ignoreAttacksOn, volleys, sieged, undefined, effects);
    if (
      a.kind === "tacticalJump" &&
      rewritten.to &&
      applied.placement !== placement
    ) {
      fWarped.push({ from: rewritten.from, to: rewritten.to });
    }
    placement = applied.placement;
    mines = applied.mines;
    log.special("specialAfter", rewritten, {
      ...(a.kind === "deploy" && a.unit ? { unit: a.unit } : {}),
      ...(applied.victim ? { victim: applied.victim } : {}),
      ...(applied.collider ? { collider: applied.collider } : {}),
      ...(applied.mineColor ? { mineColor: applied.mineColor } : {}),
    });
  }

  resolved = {
    ...resolved,
    promotions: [...gasPromotions, ...classical.promotions],
  };

  for (const color of ["w", "b"] as const) {
    if (minesFor(mines, color).length > MAX_MINES_PER_SIDE) {
      throw new Error(`endScTurn: ${color} mine cap exceeded`);
    }
  }

  {
    let w = 0;
    let b = 0;
    for (const ch of placement) {
      if (ch === "K") w += 1;
      else if (ch === "k") b += 1;
    }
    if (w !== 1 || b !== 1) {
      throw new Error(
        `endScTurn: illegal Command Center count (w=${w} b=${b}) after resolve: ${placement}`,
      );
    }
  }

  return finish({
    resolved,
    afterB,
    bMoves,
    fMoves,
    queue: [...actions],
    specialsUsed: collectSpecialsUsed(
      collided.size ? actions.filter(a => !collided.has(a)) : actions,
      classicalMoves,
      placement,
      bMoves,
      fMoves,
      resolved.promotions,
      warped,
      fWarped,
    ),
  });
};
