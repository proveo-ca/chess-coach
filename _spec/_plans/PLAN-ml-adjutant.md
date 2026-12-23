# StarChess ML Adjutant

## Current baseline

StarChess offers Naive, Strategic, and ML in Single Player. The ML worker starts on CPU and warms the [WebLLM scorer](../ml-webgpu-policy.puml) when its assets are available. It scores plans from the Adjutant's recipient view. The worker rescans the same batch on CPU if WebLLM fails. The engine admits the selected plan. Strategic handles worker or admission failures. Review retains the opponent and the final engine turn. [Browser architecture](../apps/starchess/architecture/ml-adjutant.puml)

The three-way ladder uses shared openings with swapped colors. The Stockfish gate gives both seats the same planning budget. Treat an aborted game separately from a completed draw. [Three-way ladder](../ml-three-way-ladder.puml) · [Stockfish gate](../ml-stockfish-gate.puml)

## Completion gate

**Continue training the [weights-only challenger](../ml-direct-policy.puml).** Keep Current Frozen in Single Player and the PR in draft. The [F* reference model](PLAN-starchess-fstar.md) can progress offline while TypeScript remains authoritative.

1. **Reproduce the baseline.** Pin the training code, rules, encoder, data splits and seeds. Verify the Frozen artifact against its original training revision. Track changes to the training recipe separately from changes to the engine.
2. **Train and freeze a candidate.** Use teacher games or replay-verified human examples. Keep held-out games and confirmation openings out of fitting. Record the checkpoint ID and use the same rules revision for training and evaluation.
3. **Beat both opponents independently.** Derive the held-out confirmation openings from the frozen candidate's checkpoint ID. Play each opening in both colors against Strategic and the upgraded Frozen hybrid. Require at least 20 complete pairs per opponent, zero aborts or fallbacks and a paired 95% Elo lower bound above zero in each matchup. If either comparison fails or remains inconclusive, continue training.
4. **Verify the browser runtime.** Check weight identity and CPU/WebLLM action parity on hardware for that checkpoint. Verify fresh play, resume and Review through Single Player. Follow the [qualification procedure](../../ML_SETUP.md#test-the-weights-only-challenger).
5. **Start a fresh blinded trial at 0/100.** Have the Executor play 100 qualifying human games. Pin the rules, engine build, planner, encoder, checkpoint and backend for the trial. Keep these games out of training during evaluation. A fallback or unmeasured turn leaves the slot open.
6. **Decide after 100 games.** The Executor reviews the results and decides whether to accept the candidate or continue training. After acceptance, replace the default hybrid with the qualified weights-only runtime. Verify the switch before merging.

### Baseline for the next training run

On 22 December 2026, weights-only checkpoint `293da477` scored **+142 Elo against Strategic** and **−111 Elo against the upgraded Frozen hybrid** under the corrected rules. Each comparison reused 32 opening pairs. These diagnostics identify the remaining gap. Use fresh held-out openings for qualification.

Preserve all **34 historical hybrid trial games** and their blinded assignments. They span 28 legacy-planner games and six on `ml-cc-v1`. The ledger lacks engine revisions. Nine games replayed exactly, another 23 matched after allowing only spent-marker differences, and two diverged in piece placement. Exclude those two from full-game training. None of the 34 counts toward the fresh 100.

## Delivery sequence

| Stage | Status | Deliverable and evidence |
| ---: | --- | --- |
| 1 | Complete | [Deterministic evaluation](../ml-live-evaluation.puml) with internal recipient estimates, a full-information graph only in Review, paired plan projections and replay verification. |
| 2 | Evaluated | The [next-action generator](../ml-challenger.puml) put 94 of 422 held-out plans in the top five. The previous ranker found 67. |
| 3 | Evaluated in simulation | The refined Human Proxy scored 25 wins, 3 draws and 52 losses in 80 games. Fresh human play remains necessary to check transfer. |
| 4 | Evaluated | A mixture of learned and Strategic replies predicted 25 of 33 held-out promotion destinations. Strategic replies alone predicted 5. |
| 5 | Evaluated | Across 39 held-out forks, 15 defenses improved the result, 36 tied and 10 worsened it. Alternatives from the same game share evidence. |
| 6 | Evaluated | Across 96 held-out Arena games, the value network achieved a Brier score of 0.480. The fixed evaluator scored 0.511 and Frozen scored 0.540. Both the network and fixed evaluator ordered 12 of 25 defense pairs correctly. |
| 7 | Both refits rejected | The first refit used 112 population games and raised the Brier score to 0.486. The initial qualification used the stage 6 value network. A second refit used 168 games and scored 0.48175 against the baseline of 0.48025. Lower scores are better. |
| 8 | Independent confirmation passed | Retrained challenger `09d61fa8` gained 181.43 Elo against Current Frozen across 400 direct games. It cleared all four bounds in the 2,400-game independent comparison. Current Frozen remains the normal ML Adjutant. |
| 9 | Hardware parity verified | Brave used a hardware adapter. Frozen and the retrained challenger each matched eight reference plans. Their p95 planning times were 20.6 and 69.8 ms in the confirmation suite. An earlier cold start under load exceeded four seconds. Each new checkpoint requires separate parity evidence. |
| 10 | Hybrid trial · 34/100 at the December audit | Preserve the [blinded comparison](../ml-blind-trial.puml) of Current Frozen and `09d61fa8` separately. The [weights-only trial](#completion-gate) awaits qualification. |

### Expanded policy comparison

The [expanded ranker](../ml-expanded-learning.puml) trained on 101 games and held out 26.
The replay audit accepted 122 complete games and five verified prefixes.
Each of 2,232 decisions yielded 256 proposals.
Of 1,810 training decisions, 895 contained the exact recorded human plan.
Of 404 projected training positions, 394 gave a meaningful ranking.
Seven lessons supplied 42 tactical positions, each repeated five times.

| Policy over the same held-out pools | Best projected plan retained out of 104 | Recorded plan retained out of 210 available |
|---|---:|---:|
| Frozen, four slots | 11 | 2 |
| Combined, four slots | 39 | 22 |
| Combined, adaptive | 54 | 37 |

These counts precede tactical overrides. The generator missed the recorded plan in 212 of 422 decisions.
Adaptive search used eight slots on all 104 projected positions.
The original four-slot baseline always reserved one slot for the Strategic plan.
The corrected run reserves the earlier development and qualification positions.
Its mine lessons accept a mine placed on the defended file before the hop.

### Retrained challenger in December 2026

The [336-game screen](../../ML_SETUP.md#retrain-and-compare-the-256-proposal-rankers) selected `full` with 37 wins, no draws and 11 losses.
The same weights with four slots scored 30/1/17.
Expanded proposals with the original weights and four slots scored 17/2/29.
Each variant played Current Frozen on both colors of the same 24 development openings.

The independent qualification used 200 new opening pairs and a 500 ms budget per decision.
It included 1,100 challenger games and 700 matched Frozen controls.
The paired bootstrap used 6,000 samples. Shared-opponent differences use percentage points of game score.

| Opponent | Challenger W/D/L | Frozen control W/D/L | Difference and 95% interval | Criterion |
| --- | ---: | ---: | --- | --- |
| Current Frozen | 295/6/99 | Direct match | +185.97 Elo [+149.05, +224.61] | Passed |
| Human Proxy | 354/5/41 | 312/11/77 | +9.75 points [+4.75, +14.75] | Passed |
| Strategic | 189/1/10 | 180/4/16 | +3.75 points [−1.00, +8.75] | Passed |
| Naive | 84/0/16 | 78/2/20 | +5.00 points [−5.00, +16.00] | Failed |

Both control opponents require a lower bound strictly above −5.00 points.
The 50 Naive pairs per arm reached exactly −5.00. The positive point estimate cannot establish noninferiority under that rule.
Against the White proxy, the challenger scored 172/5/23 and Frozen scored 154/4/42.
Against the Black proxy, they scored 182/0/18 and 158/7/35 respectively.
Only the White proxy matches the recorded human player's color.

The complete run had zero aborts and zero fallbacks.
It used the same manifest (`340913d9`) as an interrupted attempt that exceeded the deadline on seed 96003.
These results exclude that attempt and the superseded experiment that accepted incorrect mine placements.
The verifier reconstructed the scores from the final records (`27f44415`) and returned exit 2.

### Independent confirmation on new openings

The follow-up used the original selection, training run and opponents.
It raised the number of Naive pairs from 50 to 200 per model.
The manifest (`38d462ae`) fixed 200 unused opening positions, swapped colors, the 500 ms turn budget
and all four original bounds before the first game.
The verifier reconstructed the first comparison and then scored the new records (`bb3e09cf`) separately.
All 2,400 games completed without an abort or fallback.

| Opponent | Challenger W/D/L | Frozen control W/D/L | Difference and paired 95% interval |
| --- | ---: | ---: | --- |
| Current Frozen | 290/12/98 | Direct match | +181.43 Elo [+145.95, +219.52] |
| Human Proxy | 346/12/42 | 308/12/80 | +9.50 points [+4.75, +14.25] |
| Strategic | 192/0/8 | 171/2/27 | +10.00 points [+5.50, +14.75] |
| Naive | 354/4/42 | 309/5/86 | +11.125 points [+6.25, +16.125] |

The lower bound against Naive cleared −5 points.
The proxy result measures simulated play. Only the blinded trial can measure human transfer.

### Learned proposals and calibrated search

The [proposal and width comparisons](../../ML_SETUP.md#compare-learned-proposals-and-search-width)
keep the qualified checkpoint separate from experimental changes.
The training-only sequence model reproduced all weights from 5,475 action prefixes.
Both generators passed plan admission for all 108,032 proposals per arm.
The learned beam recovered 39 human plans and displaced one, raising coverage from 210 to 248 of 422 decisions.
On the 357 observations absent from training, coverage rose from 155 to 192.

The fitted cutoff was zero. Ties at five decimal places and urgent defenses get eight slots.
Training retained 177 of the 180 targets that fixed-eight search retained.
On 104 held-out positions, the original adaptive rule and fixed-eight search both retained
54 targets in 832 slots. The calibrated rule retained 54 in 804 slots, using four slots seven times.
These counts measure the shortlist before tactical overrides.

On 24 new paired starts, every variant used the combined ranker against Current Frozen.
The paired 95% intervals compare game score with the original adaptive rule in percentage points.
Timing covers the proposal and ranking step. The complete run used manifest `b0fc11b1`.
All 170 games from an interrupted attempt reproduced exactly in the complete 192-game run.
No game aborted or used a fallback.

| Variant | W/D/L | Paired difference and 95% interval | Mean slots | Proposal p95 |
| --- | ---: | ---: | ---: | ---: |
| Original adaptive | 35/0/13 | Control | 7.95 | 71.3 ms |
| Fixed eight | 35/0/13 | 0.00 [0.00, 0.00] | 8.00 | 71.9 ms |
| Calibrated | 36/0/12 | +2.08 [0.00, +6.25] | 7.88 | 61.3 ms |
| Learned proposals | 41/1/6 | +13.54 [−2.08, +29.17] | 7.94 | 86.8 ms |

The learned proposal variant scored highest. Its interval includes zero.
The human trial retains `09d61fa8`. None of the three new variants has qualified independently.

### Earlier comparisons

A 288-game screen of six variants selected expanded proposals (`e117c8f0`) with frozen weights.
The [expanded-only qualification](../../ML_SETUP.md#screen-architectural-changes-and-repeat-qualification) measured 0 direct Elo (95% interval −33.06 to +33.94).
Only the Naive comparison passed.

#### Initial paired qualification on 200 opening positions

Challenger `96d3925a` played 1,100 games. Current Frozen `dec31870` played 700 additional controls on the same openings with the same colors. A draw earns half a point. The confidence intervals resample entire opening pairs. Shared-opponent deltas compare game score percentages.

| Opponent | Challenger W/D/L | Frozen control W/D/L | Difference and 95% interval | Criterion |
| --- | ---: | ---: | --- | --- |
| Current Frozen | 187/16/197 | Direct match | −8.7 Elo [−42.7, +23.5] | Failed to establish an advantage |
| Human Proxy | 329/10/61 | 307/13/80 | +5.125 points [+0.25, +10.00] | Passed |
| Strategic | 174/1/25 | 175/4/21 | −1.25 points [−7.25, +5.00] | Lower bound below −5 |
| Naive | 75/6/19 | 77/3/20 | −0.50 points [−9.00, +8.00] | Lower bound below −5 |

The initial run aborted once on opening 71105. The [engine correction](../packages/starchess-core/resolve-turn-activity.puml) orders a departure before a landing on its origin. The table uses only the complete rerun with the original manifest. The proxy played White in 200 games per model. The challenger scored 159/200 against White and 175/200 against Black. Frozen scored 155/200 and 158.5/200 respectively. The historical human player only played White.

## Human Proxy and the Arena

The [Human Proxy](../ml-human-proxy.puml) plays a separate Arena seat. It ranks legal plans from the player's observation. Human remains the historical record of actual play. A proxy win never counts as a human win. The 127 recorded games all put Human on White, so report simulated results by color and treat Black as unvalidated transfer.

Strict replay rejects mismatches by default. The explicit `--legacy-history` mode tolerates a difference in the post-resolution `specialsUsed` marker (`U`) alone. At any other divergence, keep only the verified decisions before that step and count the game as partial. A partial replay supplies no verified terminal outcome.

Split chronologically by game before fitting. Reserve earlier copies of verified held-out decision trajectories for the final fit only. This applies to verified prefixes of partial games too.

Measure **imitation** on held-out decisions. Report how often the natural pool contains the recorded plan, how often the ranker puts it first or in the top five, and how well it reproduces promotions and gas use. Include missing targets in the denominators. Compare against the same candidate pool before training.

Measure **playing strength** separately through paired Arena outcomes. Before using proxy scores to promote a challenger, improve natural coverage of missing human plans and test interactive play after unfamiliar moves. Check whether the proxy can recover from a blocked lane, change its target after a new sighting and sustain a multi-turn attack. Validate those behaviors against fresh human games. Until then, use proxy scores for diagnosis only.

## Challenger experiments after stage 1

### Stage 2 · Autoregressive plan generation

The [challenger architecture](../ml-challenger.puml) separates the experimental generator from stages 3–8. Train a neural scorer for the next action given the recipient view and the player's admitted prefix. Follow `B* C? F* STOP`. A plan may contain before-move specials, at most one classical move and after-move specials. An immediate `STOP` represents a pass. Mask illegal continuations using phase order, gas, minerals and unit availability. Recompute legal actions after a deployment or gas move. The opponent's simultaneous queue remains private.

Split whole games before extracting action prefixes. Fit on human sequences, including the stop decision. Use bounded beam search to retain several promising prefixes and rank completed plans. Evaluate next-action loss on held-out prefixes and measure complete-plan coverage from an empty prefix without supplying answers. Compare with the current proposal pool on the same decisions. Include unreachable targets in the coverage denominator. Report tactical coverage, rejection rate, latency and the number of plans passed to search under equal budgets. Test gas advances followed by attacks, deployment plus movement, mines, promotion, pass and forced termination.

### Stages 3–10 · Imitation, training and validation

3. **Refine Human Proxy.** Refit with the improved generator and retest imitation on untouched human games. Check whether the proxy adapts to moves that differ from its demonstrations.
4. **Predict replies.** Compare the current Strategic replies with a mixture of Strategic and proxy predictions at a fixed planning budget. For each plausible hidden position, construct the opponent's view before predicting its plan. Preserve simultaneous commitments. Track promotion destination recall, visible and remembered Marine threats, gas attacks, mine use and latency. Keep human targets out of live search.
5. **Replay decisions.** Fork a verified historical game immediately before an attack. Rebuild the side's memory from the prefix. Compare the original defense with a block, a Hoverbike deployment and a mine when legal. Resolve the same unseen opposing commitment for that turn. Let both policies adapt after the fork. The original future moves only apply to the unmodified replay.
6. **Retrain value.** Use paired rollouts to identify defenses that improve outcomes. Compare policy changes and value changes separately before testing them together. Keep the stage 1 coefficients fixed for comparison.
7. **Train against a population.** Mix those examples with regular self-play against earlier checkpoints, Strategic and multiple proxy versions. Keep unseen human games and evaluation openings outside training.
8. **Check strength.** Schedule 1,100 challenger games, comprising 400 against Human Proxy, 400 against Current Frozen, 200 against Strategic and 100 against Naive. Pair colors and run a separate Current Frozen control against shared opponents on matching opening blocks. Count control games separately. Keep the shipped checkpoint unchanged. Record model IDs, seeds, budgets and acceptance margins before play. Require a positive lower 95% paired bound on improvement against the proxy and check for regressions against the other seats. Treat aborts and fallbacks as invalid runs.
9. **Verify WebLLM.** Compare weight identity, selected plans, latency and fallback rates with the Arena runner on the same fixtures. Verify both fresh and resumed Single Player games and their Review records.
10. **Check hybrid transfer.** The earlier blinded comparison allocated 50 games each to Current Frozen and hybrid challenger `09d61fa8`. Keep its results separate from simulated games and the [weights-only qualification](#completion-gate).

## Stage 1 · Deterministic position and plan evaluation

Single Player shows no evaluation or trial status. Review alone enables the full-information postgame graph. Selecting a point keeps the board, turn and component breakdown aligned. Keep `evaluateLive` internal to analysis using the visible board and recipient facts. The stage 6 value network leaves the graph's fixed coefficients unchanged.

### Score one position

Use **100 points per banked mineral** as the reference, analogous to a centipawn scale. Fix a side and score each component as its advantage over the opponent. Record the version, signed integer components and total. A win scores +100000, a draw scores 0 and a loss scores −100000. Keep nonterminal scores strictly between the win and loss sentinels. The unit expresses a mineral equivalent. It makes no claim about chess Elo or a fixed win probability.

| Component | Measurement |
| --- | --- |
| Bank | Spendable mineral balance at the same turn phase. Charge a deployment once. |
| Supply | Replacement value of surviving units, with their count and types in the trace. Keep banked minerals and deployed material separate. |
| Gas | Available gas and its contribution to special actions. |
| Vision | Useful visible squares around threats, promotion lanes and CC approaches. Track uncertain sightings separately from live vision. |
| Positioning | Promotion distance and open Tank, Mecha and Battleship lines. Avoid rewarding the same unit twice for its purchase cost. |
| Defense | Protection around the Command Center and accessible ways to block a threat. |
| Command Center | Remaining HP. Resolve terminal wins, draws and losses through the engine before comparing material. |

For a neutral deployment costing three minerals, the bank drops 300 points and replacement material rises 300. Any net improvement should come from changed threats, vision or positioning. A forced loss must rank below every nonterminal material gain.

### Score a simultaneous plan

Use the [projection library](../../packages/starchess-ml/src/projections.ts) and [plan audit CLI](../../tooling/ml/series/plan-audit.ts) to compare forecasts with actual outcomes.

- Freeze the recipient observation, memory, bank, hypotheses, reply probabilities, common random seeds and search horizon before evaluating any plan. Project each legal candidate against the same weighted replies. Keep inputs immutable across comparisons. Do not condition an enemy commitment on an unseen candidate.
- Score a common planning boundary after settlement and turn-opening events. Compute the expected score for each plan and its difference from the starting position. Also report the difference from the incumbent plan and the gap to the best evaluated alternative. A comparison against the incumbent cancels common effects such as income.
- Keep the chosen plan's forecast separate from the realized change observed after resolution. Record the contribution of each component and the residual between forecast and observation. An omniscient replay score belongs only in offline diagnostics. Live scoring must give identical results for identical recipient histories, even when the true hidden board differs.
- Pin engine and feature versions, coefficients, rounding, canonical action order and tie breaks. Use fixed-point accumulation with a documented rounding boundary and fixed work per projection. Report incomplete work explicitly. Give identical inputs identical output regardless of machine speed.

For a nonterminal projection, use `E(plan) = Σᵣ p(r) × score(settle(plan, r))`. Each reply `r` includes its hidden-position hypothesis. The weights sum to one. For example, assume the opponent may advance a Marine or hold its position. Both sides commit simultaneously.

| Plan | Advance (75%) | Hold (25%) | Expected points |
| --- | ---: | ---: | ---: |
| Incumbent | −200 | +80 | −130 |
| Candidate | −40 | +40 | −20 |
| Best evaluated alternative | −20 | +60 | 0 |

The candidate improves on the incumbent by 110 points. Its regret is 20 points, the gap to the best evaluated plan. Terminal outcomes take precedence over this material scale. A forced win outranks every nonterminal score, and a forced loss ranks last.

### Verify historical positions before training

The 480 Arena receipts record outcomes and history digests. Use the [Arena corpus CLI](../../tooling/ml/series/arena-corpus.ts) to reconstruct positions from the original revision, opening manifests, seeds, models and planning profiles. Verify both the terminal result and history digest before admitting a reconstructed game. Exclude mismatches and report counts. Future runs should retain a versioned local decision trace with the observation, admitted plans, common projections, chosen plan, component scores and resolved state.

### Stage 6 calibration against the stage 1 baseline

Split by game and opening family before fitting. Keep both colors, repeated trajectories and all forks together. Fit non-bank coefficients on training outcomes only. Compare held-out win/draw/loss calibration and ranking against the existing value evaluator and a material-only baseline. Measure whether the predicted ordering survives paired continuations. Recheck on fresh human games.

Test side reversal on mirrored full positions, equivalent hidden states, neutral deployments, promotion, mines, last-life CC defense, terminal ordering, reproducible traces and exact component sums. Require a fresh paired Arena comparison before promoting a scoring change into the contender.

## Verification

The original training revision `c68fdc664` reproduced Frozen byte for byte. The shipped weights matched all 64 reference plans before and after the gas corrections. At the December audit, `pnpm ml:freeze --check` produced a different policy ID even with the original engine package.

Restore a reproducible baseline without overwriting Frozen or changing its expected identity. Run the frozen-plan fixture before comparing strength. Keep the opening selection procedure, timing and acceptance criteria fixed across challengers. [ML setup](../../ML_SETUP.md)

Read the cross-project learning primer for design alternatives and evaluation methods. The prior branch tip contains the original runs and verification records. [Orrery primer](https://github.com/proveo-ca/orrery/pull/12) · [Archived StarChess revision](https://github.com/proveo-ca/chess-coach/tree/c68fdc664482404b34782854caac7e5ebc79030d)
