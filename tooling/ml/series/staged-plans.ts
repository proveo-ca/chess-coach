// SPEC: _spec/ml-architecture-series.puml
import { decodeObservation, type Candidate, type Observation } from "../../../packages/contracts/src/index";
import { enumerateCandidates } from "../../../packages/policy/src/index";
import { toCandidateAction } from "../../../packages/runtime/src/ladder/candidate-row";
import { LadderPlanRejection, validatePlanAgainstParent } from "../../../packages/runtime/src/ladder/drivers";
import { actionKey, familyKey, planKey } from "../../../packages/runtime/src/ladder/plan-key";
import {
  AddScActionError,
  CC_MAX_LIVES,
  UNIT_COST,
  addScAction,
  applyStoredIncome,
  beginScTurn,
  endScTurn,
  mapToPlacement,
  placementToMap,
  scOutcome,
  type ScActionInput,
  type ScFenSnapshot,
  type StarChessColor,
} from "../../../packages/starchess-core/src/engine/index";
import { value, type SearchProposer } from "../../../packages/starchess-ml/src/search";

type Action = Candidate["actions"][number];
type Plan = readonly ScActionInput[];
type Side = StarChessColor;
type Timing = Action["timing"];
type Atom = { action: Action; merit: number };

const STAGES = ["B", "B", "C", "F", "F"] as const;
const settings = {
  strategicPool: 24,
  beamWidth: 8,
  atomsPerTiming: 12,
  atomsPerFamily: 3,
  plansPerFamily: 2,
  maxActions: 4,
  previews: 16,
  retainedIncumbent: 2,
  maxNominations: 4,
  assumedEnemyBank: 4,
};
const other = (side: Side): Side => side === "w" ? "b" : "w";

function project(observation: Observation): ScFenSnapshot | null {
  const { side, own } = observation;
  const enemy = other(side);
  const board = new Map(observation.own.pieces.map(({ square, piece }) => [square, piece]));
  const unknown = new Set(observation.cells.filter(cell => cell.visibility === "unknown").map(cell => cell.square));
  for (const cell of observation.cells) {
    if (cell.visibility !== "unknown" && cell.piece) board.set(cell.square, cell.piece);
  }
  if (![...board.values()].some(piece => piece.color === enemy && piece.type === "k")) {
    const guess = [...observation.beliefs.cc.dist].sort((a, b) => b.p - a.p || a.square.localeCompare(b.square))
      .find(({ square, p }) => p > 0 && !board.has(square) && unknown.has(square));
    if (!guess) return null;
    board.set(guess.square, { color: enemy, type: "k" });
  }
  for (const ghost of observation.beliefs.runners) {
    if (ghost.confidence < 0.5) continue;
    const square = ghost.possible.find(at => !board.has(at) && unknown.has(at));
    if (square) board.set(square, { color: enemy, type: "p" });
  }
  return {
    placement: mapToPlacement(board),
    turn: observation.turn,
    phase: "P",
    ccLives: { w: CC_MAX_LIVES, b: CC_MAX_LIVES, [side]: own.ccLives },
    gas: { w: own.gasIncome, b: own.gasIncome, [side]: own.gas },
    gasIncome: { w: own.gasIncome, b: own.gasIncome },
    stored: { w: settings.assumedEnemyBank, b: settings.assumedEnemyBank, [side]: own.minerals },
    queue: { actions: [] },
    mines: own.mines.map(at => ({ color: side, at })),
    siegedTanks: own.siegedTanks,
  };
}

function atomsFor(observationJson: string, projection: ScFenSnapshot, side: Side, strategicPlans: readonly Plan[]) {
  const board = placementToMap(projection.placement);
  const atoms = new Map<string, Atom>();
  function insert(action: Action, merit: number) {
    const target = "to" in action ? board.get(action.to) : undefined;
    if (target?.color === other(side)) merit += target.type === "k" ? 12 : UNIT_COST[target.type];
    if (action.kind === "classical" || action.kind === "stimStep") {
      const direction = side === "w" ? 1 : -1;
      merit += direction * (Number(action.to[1]) - Number(action.from[1])) * 0.05;
      if (action.promotion) merit += UNIT_COST[action.promotion];
    }
    const key = actionKey(action);
    if ((atoms.get(key)?.merit ?? -Infinity) < merit) atoms.set(key, { action, merit });
  }
  for (const [rank, plan] of strategicPlans.entries()) {
    for (const action of plan) insert(toCandidateAction(action), 2 / (rank + 1));
  }
  for (const candidate of enumerateCandidates(observationJson).candidates) {
    for (const action of candidate.actions) insert(action, 0);
  }

  const sorted = [...atoms.entries()].sort(([aKey, a], [bKey, b]) => b.merit - a.merit || aKey.localeCompare(bKey));
  const grouped: Record<Timing, Atom[]> = { B: [], C: [], F: [] };
  const counts = new Map<string, number>();
  for (const [, atom] of sorted) {
    const { action } = atom;
    const group = grouped[action.timing];
    if (group.length >= settings.atomsPerTiming) continue;
    const family = action.timing === "C" ? `C:${action.from}` : `${action.timing}:${action.kind}`;
    const count = counts.get(family) ?? 0;
    if (count >= settings.atomsPerFamily) continue;
    counts.set(family, count + 1);
    group.push(atom);
  }
  return grouped;
}

type Node = {
  actions: readonly Action[];
  queued: ScFenSnapshot;
  spend: number;
  score: number;
  key: string;
};

function preview(queued: ScFenSnapshot, spend: number, side: Side): number {
  const next = endScTurn(queued, { skipTurnStartChecks: true }).next;
  const advanced = scOutcome(next) ? next : beginScTurn(next).next;
  const bank = applyStoredIncome({ ...queued.stored!, [side]: queued.stored![side] - spend }, next.turn);
  return value(advanced, bank, side);
}

function compare(left: Node, right: Node): number {
  return right.score - left.score || left.actions.length - right.actions.length || left.key.localeCompare(right.key);
}

function retain(nodes: Iterable<Node>, limit: number): Node[] {
  const counts = new Map<string, number>();
  const retained: Node[] = [];
  for (const node of [...nodes].sort(compare)) {
    const family = familyKey(node.actions);
    const count = counts.get(family) ?? 0;
    if (count >= settings.plansPerFamily) continue;
    counts.set(family, count + 1);
    retained.push(node);
    if (retained.length === limit) break;
  }
  return retained;
}

export function prepareStaged(): { propose: SearchProposer; evidence: object } {
  const totals = {
    windows: 0,
    projectedWindows: 0,
    partialsAdmitted: 0,
    partialsRejected: 0,
    nomineesRejectedByReferee: 0,
    windowsWithNovelProposal: 0,
    novelProposals: 0,
    projectedPreviews: 0,
    novelFamilies: {} as Record<string, number>,
  };
  const propose: SearchProposer = (snapshot, ctx, incumbent, strategic) => {
    totals.windows++;
    if (!ctx.observationJson || incumbent.length === 0) return incumbent;
    const observation = decodeObservation(ctx.observationJson);
    if (observation.side !== ctx.side) throw new Error("Staged proposal: observation side mismatch");
    const projection = project(observation);
    if (!projection) return incumbent;
    totals.projectedWindows++;
    const atoms = atomsFor(ctx.observationJson, projection, ctx.side, strategic(settings.strategicPool));
    const root: Node = { actions: [], queued: projection, spend: 0, score: 0, key: planKey([]) };
    const visited = new Map([[root.key, root]]);
    let beam = [root];
    for (const timing of STAGES) {
      const extensions = new Map(beam.map(node => [node.key, node]));
      for (const node of beam) {
        if (node.actions.length >= settings.maxActions) continue;
        for (const { action, merit } of atoms[timing]) {
          const actions = [...node.actions, action];
          const key = planKey(actions);
          if (extensions.has(key)) continue;
          const earlier = visited.get(key);
          if (earlier) {
            extensions.set(key, earlier);
            continue;
          }
          const spend = node.spend + (action.kind === "deploy" ? UNIT_COST[action.unit] : 0);
          if (spend > observation.own.minerals || action.kind === "deploy" && node.spend > 0) continue;
          let queued: ScFenSnapshot;
          try {
            queued = addScAction({ snapshot: node.queued, action }).snapshot;
          } catch (error) {
            if (!(error instanceof AddScActionError)) throw error;
            totals.partialsRejected++;
            continue;
          }
          totals.partialsAdmitted++;
          const extension = { actions, queued, spend, score: node.score + merit, key };
          visited.set(key, extension);
          extensions.set(key, extension);
        }
      }
      beam = retain(extensions.values(), settings.beamWidth);
      if (!beam.some(node => node.actions.length === 0)) beam = [...beam.slice(0, -1), root];
    }

    const incumbentKeys = new Set(incumbent.map(planKey));
    const nominated = incumbent.slice(0, settings.retainedIncumbent);
    const families = new Set<string>();
    const previewBatch = retain([...visited.values()].filter(node => node.actions.length > 0), settings.previews)
      .map(node => ({ ...node, score: preview(node.queued, node.spend, ctx.side) }));
    totals.projectedPreviews += previewBatch.length;
    for (const node of previewBatch.sort(compare)) {
      if (nominated.length >= settings.maxNominations) break;
      const family = familyKey(node.actions);
      if (incumbentKeys.has(node.key) || families.has(family)) continue;
      try {
        validatePlanAgainstParent(snapshot, ctx.side, ctx.bank, node.actions);
      } catch (error) {
        if (!(error instanceof LadderPlanRejection)) throw error;
        totals.nomineesRejectedByReferee++;
        continue;
      }
      families.add(family);
      totals.novelFamilies[family] = (totals.novelFamilies[family] ?? 0) + 1;
      nominated.push(node.actions);
    }
    totals.novelProposals += families.size;
    if (families.size > 0) totals.windowsWithNovelProposal++;
    return [...nominated, ...incumbent.slice(settings.retainedIncumbent)].slice(0, settings.maxNominations);
  };
  return { propose, evidence: { settings, stages: STAGES, totals } };
}
