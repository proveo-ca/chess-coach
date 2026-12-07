# StarChess three-way ladder

**Status** · Implemented and measured on 40 fresh openings.

## Strategic objective

Measure shipped Strategic, staged search, and the learned Adjutant directly on a common opening panel. Establish which challengers clear a superiority gate against Strategic and whether a direct matchup separates the two challengers. Preserve playable Review exports from the rated executions. [Architecture](../ml-three-way-ladder.puml)

## Frozen entrants

| Entrant | Plan selection | Leaf value |
|---|---|---|
| Strategic | Shipped `strategicDriver` | Shipped candidate ordering |
| Staged search | Confirmed bounded B/C/F shortlist and projected reply search | Heuristic evaluator |
| Learned Adjutant | Confirmed search-trained proposer and projected reply search | Confirmed outcome evaluator from 18 training games |

Check the learned policy and evaluator digests against the confirmed receipts before rated play. Freeze source hashes, entrants, schedule, opening identities, and statistical settings in the predeclaration. Keep training and architecture choices fixed for the run. [Value-scale receipt](../../_work/ml-architecture-pilot/series/receipts/value-curve-0qxKgT/summary.json)

## Paired experiment

Select 40 distinct opening snapshots and banks from the diversified prologue generator. Exclude identities from the legacy, architecture series, and value-curve training and evaluation panels. Run every entrant pairing in both colors from each opening. The full schedule has 120 opening pairs and 240 games. Give each pairing and opening a stable unit ID.

Report wins, draws, losses, aborts, paired Elo, and mean and p95 driver planning latency. Use Bonferroni-adjusted 98.33% intervals for the three head-to-head comparisons. A superiority verdict requires all 40 pairs to finish, zero aborts, and a lower Elo bound greater than zero. Strategic-anchored point estimates may summarize the common ladder. The paired intervals govern the direct strength verdicts.

## Replay contract

Observe the actual ladder game through detached start, opened, and settled events. Capture happens outside planning timers and admission handling. Include each settlement and each opening that changed the position. Validate the final outcome, turn count, history digest, and Review packing round trip. Group all finished replays by pairing and retain abort diagnostics in the result receipt.

## Verification

Run the frozen round robin with `pnpm ladder:three-way`.

| Verification | Acceptance criterion |
|---|---|
| Opening panel | Exactly 40 fresh identities and two colors per pairing on every opening |
| Replay observer | Deterministic game record survives observer mutation of its detached payload |
| Replay adapter | Captured final position agrees with the rated result and decodes through Review |
| Full ladder | All 240 scheduled records are accounted for with model and source provenance |
| Static checks | Strict TypeScript and PlantUML validation pass |

## Recorded ladder

All 240 games finished, with zero aborts and zero fallbacks. The table reports the named entrant against its opponent. The Elo interval is paired and adjusted across the three comparisons.

| Entrant | Opponent | Wins–draws–losses | Elo difference | 98.33% interval |
|---|---|---:|---:|---:|
| Learned Adjutant | Strategic | 63–2–15 | +239 | +141 to +366 |
| Staged search | Strategic | 68–2–10 | +316 | +213 to +463 |
| Staged search | Learned Adjutant | 55–4–21 | +157 | +57 to +274 |

The shared-panel fit places Strategic at 0 Elo, the learned Adjutant at +215, and staged search at +352. In their direct matchup, p95 driver planning took 35 ms for the learned Adjutant and 70 ms for staged search. [Run summary](../../_work/ml-architecture-pilot/series/receipts/three-way-MuDjIj/summary.json)

Each Review export contains 80 finished games. [Learned vs Strategic](../../_work/ml-architecture-pilot/series/receipts/three-way-MuDjIj/ml-vs-strategic.review.json) · [Staged vs Strategic](../../_work/ml-architecture-pilot/series/receipts/three-way-MuDjIj/staged-vs-strategic.review.json) · [Learned vs staged](../../_work/ml-architecture-pilot/series/receipts/three-way-MuDjIj/ml-vs-staged.review.json)
