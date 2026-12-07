# StarChess ML Adjutant

## Current baseline

StarChess offers Naive, Strategic, and ML in Single Player. ML runs the frozen Float64 policy in a CPU Web Worker. The worker scores candidate plans from the Adjutant's recipient view. The engine admits the selected plan, and Strategic handles fallback turns. Review retains the opponent and the final engine turn. [Browser architecture](../apps/starchess/architecture/ml-adjutant.puml)

The three-way ladder uses shared openings with swapped colors. The Stockfish gate gives both seats the same planning budget. Treat an aborted game separately from a completed draw. [Three-way ladder](../ml-three-way-ladder.puml) · [Stockfish gate](../ml-stockfish-gate.puml)

## Completion gate

1. Establish weight and plan-selection parity for the requested WebLLM runner.
2. Verify play, resume, and Review with that runner via the Single Player entry point.
3. Have the Executor play 100 games against the trained opponent. Use those games to decide whether to train further.

## Verification

Regenerate the model and run the frozen-plan fixture before comparing strength. Keep opening selection, timing, and acceptance criteria fixed across challengers. Follow the setup guide to run the maintained checks and evaluation tools. [ML setup](../../ML_SETUP.md)

Read the cross-project learning primer for design alternatives and evaluation methods. The prior branch tip contains the original runs and verification records. [Orrery primer](https://github.com/proveo-ca/orrery/pull/12) · [Archived StarChess revision](https://github.com/proveo-ca/chess-coach/tree/c68fdc664482404b34782854caac7e5ebc79030d)
