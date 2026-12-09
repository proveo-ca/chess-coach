// SPEC: _spec/ladder-runtime.puml

/** Ladder — the Level 3 strength gate over the common-parent arbiter. */
export { LADDER_BOOTSTRAP_SEED, LADDER_STREAM_VERSION, bootstrapRng, deriveLadderStream } from "./rng";
export type { LadderStreamPurpose } from "./rng";
export { schedule } from "./schedule";
export type { LadderSchedule, LadderScriptId, LadderSeedPlan, PairedUnit } from "./schedule";
export {
  LadderPlanRejection,
  LadderTimeoutError,
  validatePlanAgainstParent,
} from "./drivers";
export type { LadderPlan, LadderRecipientContext, LadderSideDriver, LadderSnapshotContext } from "./drivers";
export { OPENING_VERSION, openingForSeed } from "./openings";
export type { LadderOpening } from "./openings";
export { decodeLadderGame, deterministicCore, ladderDecisionShape, ladderGameShape } from "./record";
export type { LadderDecision, LadderGameRecord } from "./record";
export { NAIVE_SCRIPT_ID, STRATEGIC_SCRIPT_ID, naiveDriver, strategicDriver } from "./strategic-script";
export { runLadderGame, runSchedule } from "./runner";
export type { LadderReplayStep, LadderRunnerConfig } from "./runner";
export { hashScorer, mlScript, portFromScorerFn } from "./ml-script";
export type { MlScorerFn, MlScriptOptions } from "./ml-script";
export type { FrozenScorePort } from "../policy-session";
export { pairDiffCi, rate } from "./rating";
export type { LadderRating, LadderRatingEntry, PairDiff, RatingOptions } from "./rating";
export { agreementGate, gate } from "./gate";
export type {
  AgreementGateConfig,
  LadderAgreementVerdict,
  LadderGateConfig,
  LadderGateKind,
  LadderGateVerdict,
} from "./gate";
export { actionKey, buildCoverageCorpus, coverageProbe, familyKey, planKey } from "./coverage";
export type { CoverageFamilyRow, CoveragePosition, CoverageReport, PlanAction } from "./coverage";
export { summarizeDecisions } from "./decisions";
export type { DecisionSummary, DecisionSummaryOptions } from "./decisions";
export { CheckpointScorer } from "./checkpoint-port";
export type { CheckpointScorerOptions } from "./checkpoint-port";
export { MATCH_HISTORY_SEED_BASE, harvestMatchHistoryWinners } from "./match-history";
export type { MatchHistoryGame, MatchHistoryGameRow, MatchHistoryWinnerReport } from "./match-history";
export {
  BC_CAMPAIGN_VERSION,
  BC_INJECTED_SCRIPT_ID,
  BC_LABEL_SOURCE,
  BC_SCRIPT_ID,
  BC_TRAIN_SEED_FLOOR,
  bcCampaign,
  bcPredeclaration,
  buildBcDecision,
  groupBcEpisodes,
  harvestBcWindows,
  planBcDecision,
} from "./bc-campaign";
export type {
  BcBars,
  BcCampaignConfig,
  BcCampaignReceipt,
  BcCorpusReport,
  BcDecision,
  BcEpisodeReceipt,
  BcEpisodeSlice,
  BcPredeclaration,
  BcRequestPlan,
  BcWindow,
} from "./bc-campaign";
