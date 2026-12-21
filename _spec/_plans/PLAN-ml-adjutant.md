# StarChess ML Adjutant

## Current baseline

StarChess offers Naive, Strategic, and ML in Single Player. ML runs the frozen Float64 policy in a CPU Web Worker. The worker scores candidate plans from the Adjutant's recipient view. The engine admits the selected plan, and Strategic handles fallback turns. Review retains the opponent and the final engine turn. [Browser architecture](../apps/starchess/architecture/ml-adjutant.puml)

The three-way ladder uses shared openings with swapped colors. The Stockfish gate gives both seats the same planning budget. Treat an aborted game separately from a completed draw. [Three-way ladder](../ml-three-way-ladder.puml) · [Stockfish gate](../ml-stockfish-gate.puml)

## Completion gate

1. Establish weight and plan-selection parity for the requested WebLLM runner.
2. Verify play, resume, and Review with that runner via the Single Player entry point.
3. Have the Executor play 100 games against the trained opponent. Use those games to decide whether to train further.

## Human Proxy and the Arena

The [Human Proxy](../ml-human-proxy.puml) plays a separate Arena seat. It ranks legal plans from the player's observation. Human remains the historical record of actual play. A proxy win never counts as a human win. The 127 recorded games all put Human on White, so report simulated results by color and treat Black as unvalidated transfer.

Strict replay rejects mismatches by default. The explicit `--legacy-history` mode tolerates a difference in the post-resolution `specialsUsed` marker (`U`) alone. At any other divergence, keep only the verified decisions before that step and count the game as partial. A partial replay supplies no verified terminal outcome.

Split chronologically by game before fitting. Reserve earlier copies of verified held-out decision trajectories for the final fit only. This applies to verified prefixes of partial games too.

Measure **imitation** on held-out decisions. Report how often the natural pool contains the recorded plan, how often the ranker puts it first or in the top five, and how well it reproduces promotions and gas use. Include missing targets in the denominators. Compare against the same candidate pool before training.

Measure **playing strength** separately through paired Arena outcomes. Before using proxy scores to promote a challenger, improve natural coverage of missing human plans and test interactive play after unfamiliar moves. Check whether the proxy can recover from a blocked lane, change its target after a new sighting and sustain a multi-turn attack. Validate those behaviors against fresh human games. Until then, use proxy scores for diagnosis only.

## Planned experiments after the proxy

1. **Predict replies.** Compare the current Strategic replies with a mixture of Strategic and proxy predictions at a fixed planning budget. For each plausible hidden position, construct the opponent's view before predicting its plan. Preserve simultaneous commitments. Track promotion destination recall, visible and remembered Marine threats, gas attacks, mine use and latency. Keep human targets out of live search.
2. **Replay decisions.** Fork a verified historical game immediately before an attack. Rebuild the side's memory from the prefix. Compare the original defense with a block, a Hoverbike deployment and a mine when legal. Resolve the same unseen opposing commitment for that turn. Let both policies adapt after the fork. The original future moves only apply to the unmodified replay.
3. **Train on alternatives.** Use paired rollouts to identify defenses that improve outcomes. Mix those examples with regular self-play against earlier checkpoints, Strategic and multiple proxy versions. Keep unseen human games and evaluation openings outside training. Compare policy changes and value changes separately before testing them together.
4. **Check strength.** Proposed budgets per challenger are 400 games against Human Proxy, 400 against Current Frozen, 200 against Strategic and 100 against Naive. Pair colors and reuse opening blocks for baseline comparisons. Record model IDs, seeds, budgets and acceptance margins before play. Require a positive lower 95% paired bound on improvement against the proxy and check for regressions against the other seats. Treat aborts and fallbacks as invalid runs.
5. **Check transfer.** Run a fresh, blinded human comparison with randomized assignment to Current Frozen or the challenger. A proposed 100-game comparison gives each model 50 games. Track actual model IDs and fallback turns. Report the score difference and uncertainty separately from simulated games. This comparison leaves the 100-game completion gate above intact.

## Planned deterministic position and plan evaluation

Build a read-only evaluator first. The first milestone is a repeatable explanation of how a chosen plan changes the position. Compare its predictions with outcomes before allowing it to affect search or retraining.

### Score one position

Use **100 points per banked mineral** as the proposed reference, analogous to a centipawn scale. Fix a side and score each component as its advantage over the opponent. Store the raw features, weighted components and total. The unit expresses a mineral equivalent. It makes no claim about chess Elo or a fixed win probability.

| Component | Proposed measurement |
| --- | --- |
| Bank | Spendable mineral balance at the same turn phase. Charge a deployment once. |
| Supply | Replacement value of surviving units, with their count and types in the trace. Keep banked minerals and deployed material separate. |
| Vision | Useful visible squares around threats, promotion lanes and CC approaches. Track uncertain sightings separately from live vision. |
| Positioning | Promotion distance, open Tank, Mecha and Battleship lines, reachable defenses, mine control and gas-enabled threats. Avoid rewarding the same unit twice for its purchase cost. |
| Command Center | Remaining HP and immediate danger, with a separate term for the last life. Resolve terminal wins, draws and losses through the engine before comparing material. |

For a neutral deployment costing three minerals, the bank drops 300 points and replacement material rises 300. Any net improvement should come from changed threats, vision or positioning. A forced loss must rank below every nonterminal material gain.

### Score a simultaneous plan

- Freeze the recipient observation, memory, bank, hypotheses, reply probabilities, common random seeds and search horizon before evaluating any plan. Project each legal candidate against the same weighted replies. Do not condition an enemy commitment on an unseen candidate.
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

### Build and validate the evaluation corpus

The 480 Arena receipts record outcomes and history digests. Reconstruct positions from the original revision, opening manifests, seeds, models and planning profiles. Verify both the terminal result and history digest before admitting a reconstructed game. Exclude mismatches and report counts. Future runs should retain a versioned local decision trace with the observation, admitted plans, common projections, chosen plan, component scores and resolved state.

Split by game and opening family before fitting. Keep both colors, repeated trajectories and all forks together. Fit non-bank coefficients on training outcomes only. Compare held-out win/draw/loss calibration and ranking against the existing value evaluator and a material-only baseline. Measure whether the predicted ordering survives paired continuations. Recheck on fresh human games.

Test side reversal on mirrored full positions, equivalent hidden states, neutral deployments, promotion, mines, last-life CC defense, terminal ordering, reproducible traces and exact component sums. Require a fresh paired Arena comparison before promoting a scoring change into the contender.

## Verification

Regenerate the model and run the frozen-plan fixture before comparing strength. Keep opening selection, timing, and acceptance criteria fixed across challengers. Follow the setup guide to run the maintained checks and evaluation tools. [ML setup](../../ML_SETUP.md)

Read the cross-project learning primer for design alternatives and evaluation methods. The prior branch tip contains the original runs and verification records. [Orrery primer](https://github.com/proveo-ca/orrery/pull/12) · [Archived StarChess revision](https://github.com/proveo-ca/chess-coach/tree/c68fdc664482404b34782854caac7e5ebc79030d)
