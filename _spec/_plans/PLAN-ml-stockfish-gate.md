# StarChess equal-time Stockfish gate

**Status** · Phase 4 equal-time strength gate passed at 200 ms.

## Phase 4 objective

Measure the confirmed StarChess ML Adjutant against Strategic with a real Stockfish feed. Use the same wall-clock decision budget and the same opening panel for both entrants. A passing result establishes superiority for this pairing. [Architecture](../ml-stockfish-gate.puml) · [Phase 4 roadmap](PLAN-ml-adjutant.md#phase-4--native-scfen-evaluator-mlevaluator)

## Frozen entrants

| Entrant | Planning and evaluation |
|---|---|
| StarChess ML | Confirmed search-trained policy, projected reply search, and the outcome value fit from 18 training games |
| Stockfish-assisted Strategic | Shipped strategic ranking with native Stockfish scores for each eligible solo post-resolution position |

Strategic resolves each candidate with only its own planned actions before projecting the resulting board to classical FEN. The FEN gives the opponent the next turn. Strategic applies the returned scores to candidate ranking and commits through StarChess legality. Projection refusals retain Strategic's ordinary ranking and enter the diagnostic receipt.

Require the real UCI implementation. Start a fresh Stockfish process per game with one thread and 16 MiB of hash. Record the executable digest and runtime identity. Reproduce the confirmed policy and value digests before play. [Confirmed model receipt](../../_work/ml-architecture-pilot/series/receipts/three-way-MuDjIj/predeclaration.json)

## Paired protocol

- Freeze 24 distinct held-out opening identities and two separate warm-up identities. Exclude openings from earlier panels. An identity covers the position snapshot and bank.
- Warm both planners before rated play. Play both color assignments from every held-out opening and run the pairs serially.
- Give each seat a 150 ms planning deadline in the initial comparison. Charge candidate generation, feature encoding, evaluation, and Stockfish I/O inside the run's deadline. Record each elapsed time before the chosen plan reaches the common-parent arbiter.
- Reserve 18 ms for Strategic's ranking and plan construction after the feed. The feed retains a further 8 ms for UCI responses and allocates the remaining time across distinct positions.
- Predeclare the schedule, deadline, source digests, engine identity, model identity, and gate. Keep these inputs fixed during the rated games.

## Acceptance and evidence

Run the gate with `STOCKFISH_PATH=/path/to/stockfish pnpm ladder:stockfish-gate`.

Require 24 complete eligible pairs, zero aborts or disallowed fallbacks, and a 95% paired Elo interval with a lower bound above zero. Require at least one turn in each pair where Stockfish returns real scores for two distinct projected positions. Timed-out engine responses must drain or their process must retire before a later request.

Report game results, paired Elo, feed exposure, projection refusals, ordinary Strategic fallback, and budget overruns. Include latency measurements for each seat. Export rated finishes through the existing Review adapter and preserve abort diagnostics in the ladder receipts.

| Verification | Acceptance criterion |
|---|---|
| Projection | The feed receives settled candidate boards with the proper side to move |
| Deadline | Both drivers share the planning cap. Late responses cannot supply a later query |
| Comparator | The receipt confirms real UCI identity and distinct candidate evaluations |
| Ladder | Account for all 48 games with paired openings and colors |
| Replays | Validate exported finishes against the engine record |
| Static checks | Strict TypeScript and PlantUML validation pass |

## Initial result

The ML Adjutant finished 35–1–11 against Stockfish-assisted Strategic under the 150 ms cap. One ML decision took 151.739 ms at seed 5219, window 32. The abort left 23 complete opening pairs, so the gate was inconclusive. The Elo estimate was **+193.30** with a paired 95% interval of **+83.78 to +323.55**. [Initial receipt](../../_work/ml-architecture-pilot/series/receipts/stockfish-gate-3xONbT/summary.json)

Stockfish scored at least two distinct FENs in one turn of every opening pair. Its engine reported zero timeouts, failures, or fallbacks. All 47 finished games produced valid Review replays.

## First confirmation

Run one predeclared confirmation with `--confirmation` and a **200 ms** deadline for both seats. Use 24 different held-out opening identities and two separate excluded warm-ups. Keep the frozen entrants, paired colors, real Stockfish exposure requirement, and all eligibility and strength criteria. Record the confirmation separately from the initial receipt.

The ML Adjutant finished 31–4–10. Stockfish exited in three games, leaving 21 complete eligible pairs. The gate was inconclusive. The Elo estimate was **+173.46** with a paired 95% interval of **+57.75 to +274.73**. [First confirmation receipt](../../_work/ml-architecture-pilot/series/receipts/stockfish-gate-ha5p1c/summary.json)

Stockfish met the exposure requirement in all 24 pairs. Both planners reported zero timeouts, and the longest ML decision took 169.29 ms. All 45 finished games produced Review exports.

## Post-fix confirmation

Stockfish 19 checks whether missing pawns account for any excess knights, bishops, rooks, or queens. The classical FEN projector lacked this guard. A native executable check independently reproduced the material rejection. The post-fix comparison screens those positions before sending candidates to Stockfish. [Stockfish 19 FEN parser](https://github.com/official-stockfish/Stockfish/blob/sf_19/src/position.cpp#L273-L289) · [Native reproduction](../../_work/ml-architecture-pilot/series/receipts/stockfish-gate-ha5p1c/projection-diagnostic.stdout)

Run one predeclared post-fix confirmation with `--confirmation 2` at **200 ms** per seat. Freeze 24 fresh held-out opening identities and separate warm-ups after excluding both earlier comparison panels and the previous panel set. Preserve the frozen ML model, paired colors, exposure requirement, and eligibility and strength criteria.

The ML Adjutant finished 35–1–10. Two native responses timed out at the internal 182 ms cutoff, leaving 22 complete eligible pairs. The gate was inconclusive. The Elo estimate was **+208.75** with a paired 95% interval of **+79.43 to +349.47**. [Post-fix confirmation receipt](../../_work/ml-architecture-pilot/series/receipts/stockfish-gate-RLG5Jo/summary.json)

The adapter reported zero failures. Stockfish met the exposure requirement in all 24 pairs. The longest ML decision took 172.23 ms, and all 46 finished games produced Review exports.

## Timing confirmation

Allocate 18 ms for the UCI response and 8 ms for final Strategic ranking within the existing 26 ms reserve. The feed has ten more milliseconds to receive the reply. Requested native search time and the 200 ms deadline stay the same.

Run one predeclared confirmation with `--confirmation 3`. Select 24 new held-out opening identities and separate warm-ups after excluding every earlier rated and warm-up identity. Keep the frozen entrants and all eligibility and strength criteria.

The ML Adjutant finished **39–0–9**. All 24 opening pairs were eligible. There were zero aborts, timeouts, adapter failures, or disallowed fallbacks. The paired Elo estimate was **+251.08** with a 95% interval of **+135.41 to +457.49**. [Passing receipt](../../_work/ml-architecture-pilot/series/receipts/stockfish-gate-z74KtQ/summary.json)

The p95 planning time was 32.18 ms for ML and 173.54 ms for Stockfish-assisted Strategic. Stockfish met the exposure requirement in all 24 pairs. The feed scored 9,095 positions after deduplicating within each batch. It refused 690 candidates for `invalid-classical-check` and 32 for `excess-classical-material`. One window had no engine scores.

Independent verification checked 192 scheduled records across the four comparisons and 104 disjoint opening identities. It decoded all 186 terminal Review replays, including the 48 finishes in the passing confirmation. [Review export](../../_work/ml-architecture-pilot/series/receipts/stockfish-gate-z74KtQ/games.review.json) · [Verification log](../../_work/ml-architecture-pilot/series/verification/stockfish-gate/receipts.stdout)
