// SPEC: _spec/ml-expanded-learning.puml
import { expect, test } from "bun:test";
import { initializeGame, openGame } from "../../../packages/contracts/src/game-session";
import { planKey } from "../../../packages/contracts/src/plan";
import { validatePlanAgainstParent } from "../../../packages/runtime/src/ladder/drivers";
import { replayMatchHistoryGame } from "../../../packages/runtime/src/ladder/match-history";
import { matchHistoryFixture } from "../../../packages/runtime/tests/ladder-fixture";
import { mulberry32 } from "../../../packages/starchess-core/src";
import { TUTORIAL_PLANNING_PROFILE } from "../../../packages/starchess-ml/src";
import { PROPOSAL_COUNT } from "../../../packages/starchess-ml/src/policy";
import { EXPANDED_PROPOSAL_COUNT, expandedPlans } from "../../../packages/starchess-ml/src/proposals";
import { prepareSearch } from "../../../packages/starchess-ml/src/search";
import { PARAMS } from "../../../packages/starchess-ml/src/sequence";
import { compareProposals, learnedAdditions, verifyProposalFit } from "./learned-proposals";
import { snapshotContext } from "./panel";
import { encodeDecision, fitSequence } from "./train-sequence";

test("learned proposals preserve both Strategic shortlists, add legal plans and ignore hidden state", () => {
  const rng = mulberry32(123);
  const generate = learnedAdditions(Float64Array.from({ length: PARAMS }, () => rng() * 2 - 1));
  const session = openGame(initializeGame()).session;
  for (const side of ["w", "b"] as const) {
    const context = snapshotContext(session, side, () => 0.5);
    const { parent, proposalPool } = prepareSearch(session.snapshot, context, TUTORIAL_PLANNING_PROFILE);
    const shortlist = proposalPool(PROPOSAL_COUNT);
    const observation = context.observationJson!;
    const prior = new Set(expandedPlans(parent, context, observation, shortlist).map(planKey));
    const learned = generate(parent, context, observation, shortlist);
    expect(learned.some(plan => !prior.has(planKey(plan)))).toBe(true);
    const complete = [...shortlist, ...learned];
    expect(complete).toHaveLength(EXPANDED_PROPOSAL_COUNT);
    expect(new Set(complete.map(planKey)).size).toBe(complete.length);
    for (const plan of learned) validatePlanAgainstParent(parent, side, context.bank, plan);
    const enemy = side === "w" ? "b" : "w";
    const at = session.recipients[side].observation.cells.find(cell => cell.visibility === "unknown")!.square;
    const hidden = { ...parent, placement: "", mines: [{ at, color: enemy }] } as const;
    const bank = { ...context.bank, [enemy]: 0 };
    expect(generate(hidden, { ...context, bank }, observation, shortlist)).toEqual(learned);
    expect(() => generate(parent, { ...context, side: enemy }, observation, shortlist)).toThrow("recipient");
  }
}, 15_000);

test("the sequence fit excludes held-out trajectories and rejects relabeled full-data weights", () => {
  const session = openGame(initializeGame()).session;
  const decision = { observation: JSON.stringify(session.recipients.w.observation), target: [] };
  const game = matchHistoryFixture();
  const training = [{ game, trajectory: "training", decisions: [decision] }];
  const validation = [{ game, trajectory: "held-out", decisions: [] }];
  const split = { source: "a".repeat(64), training, validation, repeated: [], replay: {
    duplicates: 0, completeGames: 2, partialGames: 0, skippedResolutions: 0, markerDifferences: 0,
  } };
  const { weights } = fitSequence(encodeDecision(decision), []);
  const sequence = { id: "id", source: split.source, split: "train", weights };
  verifyProposalFit(split, sequence);
  expect(() => verifyProposalFit(split, { ...sequence, split: "full" })).toThrow("training-only");
  expect(() => verifyProposalFit(split, { ...sequence, source: "b".repeat(64) })).toThrow("training-only");
  expect(() => verifyProposalFit({ ...split, validation: training }, sequence)).toThrow("trajectory");
  weights[0] += 1;
  expect(() => verifyProposalFit(split, sequence)).toThrow("weights disagree");
  weights[0] = NaN;
  expect(() => learnedAdditions(weights)).toThrow("parameters");
  expect(() => learnedAdditions(new Float64Array(1))).toThrow("parameters");
});

test("coverage includes repeated openings but reports unseen observations separately", () => {
  const game = matchHistoryFixture();
  const decisions: Parameters<typeof compareProposals>[0]["validation"][number]["decisions"] = [];
  replayMatchHistoryGame(game, (session, plans) => {
    decisions.push({ observation: JSON.stringify(session.recipients.w.observation), target: plans.w });
  });
  const split = {
    source: "a".repeat(64), repeated: [],
    training: [{ game, trajectory: "earlier", decisions: decisions.slice(0, 1) }],
    validation: [{ game, trajectory: "later", decisions }],
    replay: { duplicates: 0, completeGames: 1, partialGames: 1, skippedResolutions: 1, markerDifferences: 0 },
  };
  const report = compareProposals(split, new Float64Array(PARAMS));
  expect(report.all.decisions).toBe(2);
  expect(report.unseenObservations.decisions).toBe(1);
  expect(report.all.learned - report.all.expanded).toBe(report.all.gained - report.all.lost);
  expect(report.rows).toEqual({ expanded: 512, learned: 512 });
}, 15_000);
