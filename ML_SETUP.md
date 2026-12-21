# StarChess ML setup

## Play the ML Adjutant

Use Node.js 22 or later, pnpm, and Bun 1.4.0. Run these commands from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm dev:starchess --host 127.0.0.1 --port 5173 --strictPort
```

Open StarChess and choose **Single Player → ML → Start**. Level 3 loads the bundled Float64
weights in a CPU Web Worker. The worker and Arena use the promotion-defense planning profile.
Strategic handles timeout and failure turns. Review shows the configured opponent, the final
engine turn, and any Strategic fallback count. [Open local StarChess](http://localhost:5173/starchess/)

The plan tracks the WebLLM version and the Executor’s 100-game trial. [ML Adjutant plan](_spec/_plans/PLAN-ml-adjutant.md)

## From engine to decision

| Layer | Role |
| --- | --- |
| `packages/starchess-core` | Owns rules, action admission, simultaneous settlement, and outcome. |
| `packages/contracts` and `packages/policy` | Derive recipient-local observations and encode candidate plans for scoring. |
| `packages/starchess-ml` | Ranks proposals with the distilled split encoder. Shallow search evaluates projected replies with the learned nonterminal value correction. |
| `apps/starchess` and `packages/starchess-arena` | Run the browser worker and headless opponent against the same frozen weights. The engine admits the chosen queue. |
| `packages/runtime` and `crates/` | Provide the native policy channel, episode training, checkpointing, and paired evaluation contracts. |

The training recipe uses a search teacher for proposal ranking and game outcomes for leaf-value
fitting. The engine-first primer covers observation boundaries, search, imitation, self-play,
human feedback, and browser runtime choices. [Orrery primer](https://github.com/proveo-ca/orrery/blob/6d6983406e495c86bb27130fecf9cbf95980d8e4/_spec/study-cases/incomplete-information-ml-primer.md)

## Reproduce the weights

```sh
pnpm ml:freeze --check
pnpm --filter @chess-coach/starchess-ml test
bun --no-env-file --no-install test tooling/ml/series
pnpm ml:typecheck
```

`ml:freeze --check` rebuilds the qualified model from fixed engine-generated openings. It checks
the model and training identities, the digest of 64 selected plans, and the shipped JSON bytes.
`pnpm ml:freeze` writes the verified model. [Training and freeze architecture](_spec/ml-architecture-series.puml)

## Train from Review and watch session health

Export your games from Review. Run from the repository root with at least two distinct decisive games.

```sh
pnpm ml:train --match-history /path/to/starchess-match-history.json --pairs 40
```

Open the printed `health.html` path in a browser. The page refreshes every five seconds during the run.
Each session gets a private directory under `.cache/ml/training-*`. The terminal prints progress and
`health.json` holds the aggregate counts, epoch measurements, model identities, and Arena result.
Use `--pairs 0` to run just the replay, training, and held-out checks.

The trainer verifies each decision and automatic turn-opening event against the engine. A replay
mismatch stops the run. It skips draws and duplicate trajectories. The winner supplies the plan
for each decision. The latest fifth of games forms the validation set. The final fit restarts
from the frozen policy and uses all eligible games with the original value coefficients.

| Report section | What to check |
| --- | --- |
| Winner plans generated | Compare the original 12 proposals with up to 256. The expanded pool includes gas advances, mines, and same-turn moves with deployments. Coverage counts exact plans available before supervision. |
| Learning curve | Compare training and validation loss. The two ranking rates distinguish naturally available plans from answers added for supervision. |
| Held-out play | Follow the recorded plan through generation, scoring in the four search slots, and final selection. This check uses the normal planner without supplied answers. |
| Arena | Each opening runs twice with colors swapped and a 500 ms planning budget. Passing requires at least 20 complete pairs and a 95% Elo interval entirely above zero. Any abort or fallback invalidates the rating. |

The experimental policy uses the expanded pool in held-out play and the Arena. The playable Adjutant
uses the qualified model. To reuse the experimental checkpoint in Bun, call
`await loadTrainingCandidate(pathToCandidateJson)` from `tooling/ml/series/train-history.ts`.
The Arena records its settings in `arena-manifest.json` and games in `arena-games.jsonl`.
[Training architecture](_spec/ml-architecture-series.puml)

## Train and play Human Proxy in the Arena

Human Proxy imitates the player's recorded plans across wins, draws and losses. It plays a
separate Arena seat. Single Player keeps the bundled ML weights. Use a Review export of human
games and the experimental `candidate.json` from `pnpm ml:train`.

```sh
pnpm ml:proxy:train --match-history /path/to/history.json
pnpm ml:proxy:arena --match-history /path/to/history.json \
  --proxy .cache/ml/human-proxy-XXXXXX/proxy.json \
  --candidate .cache/ml/training-XXXXXX/candidate.json --pairs 10
```

Use the directories printed by the two trainers. The Arena checks the proxy's source digest
against the exact export. Keep these private files under `.cache/ml/`.

Strict training stops at replay drift. For older exports, add `--legacy-history` to
`ml:proxy:train` to accept differences in the spent-special marker that clears at turn open.
For other replay differences the trainer keeps only verified decisions before the first mismatch.
Check `partialGames`, `skippedResolutions` and `markerDifferences` in `health.json`.

The trainer holds out the latest fifth of games. It reserves earlier repeats of those verified
trajectories for the final fit. The proxy and frozen rankers score the same recipient-only
proposals on the held-out games. Compare `top1`, `top5`, promotion destinations and Marine
gas use. Missing plans count as misses. `coveredValidationLoss` measures only decisions whose
recorded plan was available. The trainer can add a missing plan for supervision during fitting.
The final checkpoint uses all eligible decisions. The trainer caps encoded proposals at 850,000.

Ten pairs produce 80 simulated games across four opponents with both colors and 500 ms per
decision. Read `summary.json` from Human Proxy's perspective alongside the manifest and game
records. A fallback or abort invalidates the comparison. Treat the results as a simulation.
Only real human games measure performance against Human.
[Human Proxy architecture](_spec/ml-human-proxy.puml) · [Evaluation plan](_spec/_plans/PLAN-ml-adjutant.md)

## Compare strength and inspect games

```sh
pnpm --filter @chess-coach/starchess-arena cli --pairing strategic:ml --seeds 1 --out "$PWD/.cache/ml/arena-smoke"
pnpm ladder:three-way
STOCKFISH_PATH=/path/to/stockfish pnpm ladder:stockfish-gate
STOCKFISH_PATH=/path/to/stockfish pnpm ladder:stockfish-gate --confirmation 2
```

The Arena command is a smoke test. The three-way ladder pairs Strategic, staged heuristic search,
and the qualified ML policy on 40 common openings in both colors. The Stockfish gate compares ML
with Strategic using a real UCI Stockfish scoring feed. Each seat gets 150 ms on the initial
panel and 200 ms on a confirmation panel. The gate checks completion, feed exposure, fallback,
and the lower bound of the paired Elo interval. [Three-way ladder](_spec/ml-three-way-ladder.puml) · [Stockfish gate](_spec/ml-stockfish-gate.puml)

Full runs write predeclarations, records, summaries, and Review exports under `.cache/ml/`. Drag
a generated `*.review.json` file onto the drop area in Review’s **Arena Library**. Use the final
engine turn and replay to distinguish games on shared openings. [Review and replay](_spec/apps/starchess/replay-import.puml)

The historical Stockfish confirmation finished 39 wins, 0 draws, and 9 losses at 200 ms per
decision. The paired estimate was +251 Elo against that comparator and panel. [Archived run](https://github.com/proveo-ca/chess-coach/blob/c68fdc664482404b34782854caac7e5ebc79030d/_work/ml-architecture-pilot/series/receipts/stockfish-gate-z74KtQ/summary.json)

## Qualify a tutorial planning profile

```sh
bun --no-env-file --no-install test tooling/ml/series/tutorial-curriculum.test.ts
bun --no-env-file --no-install tooling/ml/series/tutorial-ladder.ts --phase ablation --profile marine-capture --pairs 12
bun --no-env-file --no-install tooling/ml/series/tutorial-ladder.ts --phase pilot --profile marine-capture --pairs 24
```

The ladder accepts `visible-mines`, `marine-capture`, `mine-placement`, and `combined`. Both
entrants use the shipped weights. The baseline runs the historical planner and the contender
opts into the named tactics. Each gets 500 ms per headless planning call. Each opening contributes
two games with the colors swapped. The runner records the source digest, profile, and opening
identities before play and writes pair receipts and `summary.json` under `.cache/ml/`.

Compare ablations on the same openings, then run a disjoint pilot for the selected profile.
Pass the pilot's `summary.json` to `--phase final --pilot-summary` and its `suggestedFinalPairs`
to `--pairs`. Every declared pair must finish without an abort or fallback. Qualification requires
an Elo estimate of at least +25 and a 95% paired interval with a lower bound above zero.
For a confirmation after a repair, pass the earlier `predeclaration.json` to `--after-final`.
The runner starts after the earlier seeds and excludes their position identities.

Use `promotion-shield`, `runner-mines`, or `promotion-defense` to compare the replay-derived tactics
with the qualified `combined` profile. The runner uses the same frozen weights for both seats and
reserves separate opening bands for ablation, pilot, and final. The shipped promotion-defense
profile uses the Executor's explicit human-play override of the final result.

[Tutorial curriculum and qualification](_spec/ml-tutorial-curriculum.puml)

## Native training and checks

Use Rust 1.95.0, Cargo, and a C toolchain. The native CPU learner uses Burn Flex. The Bun integration
tests expect the policy binaries and `initial-record` example under `target/debug`. Set up the
pinned reference checkout once with hoisted dependencies for the reference-bundle test.

```sh
cargo build --locked -p chess-coach-policy-io --bins --example initial-record
mkdir -p .cache/ml
git worktree add --detach .cache/ml/reference-b4b24148 b4b241481fb12de4a7344e6dba8eda775af57675
pnpm --dir .cache/ml/reference-b4b24148 install --frozen-lockfile --config.node-linker=hoisted
RAYON_NUM_THREADS=2 pnpm ml:test
```

Set `CHESS_COACH_REFERENCE_ROOT` to use another absolute path to that checkout. To run every
native CPU test, use `cargo test --workspace --all-targets --locked`. The Linux Rust integration
fixtures for the GPU job owner use Bun 1.4.0 at `/usr/local/bin/bun`. [Native runtime architecture](_spec/ml-runtime-architecture.puml)

A small behavior-cloning run trains through the native channel. It writes a checkpoint and
evaluates it against the configured baseline. Each run needs a fresh output directory.

```sh
bun --no-env-file --no-install packages/runtime/src/ladder/cli.ts bc \
  --train-seeds 1 --heldout-seeds 1 --units 1 --episodes 2 \
  --max-windows 2 --min-units 1 --min-windows 1 --skip-diagnostic \
  --out .cache/ml/ladder/bc-smoke
```

Add `--match-history /path/to/starchess-match-history.json` once per Review export to include
winner plans. The importer skips draws and malformed records. It accepts regular files up to 128 MiB,
with up to 1,000 games per file and 256 recorded plies per game. A replay divergence has its own outcome in
`match-history.json`. The engine determines the game result, and `--windows-per-episode` controls how
many planning windows reach the learner. Keep training exports and generated results out of Git.
[Native ladder and gates](_spec/ladder-gate.puml)

## Verify the browser path

```sh
pnpm --filter @chess-coach/starchess test
pnpm --filter @chess-coach/starchess-arena test
pnpm build:starchess
pnpm --filter @chess-coach/starchess check:bundle
E2E_TARGET=starchess pnpm --filter chess-coach-e2e exec playwright test --project=chromium \
  starchess-ml-opponent.spec.ts starchess-review-turns.spec.ts
```

The focused browser tests exercise a worker turn, resume, and Review using isolated game data.
Install Playwright Chromium and its system dependencies for this check. [Browser architecture](_spec/apps/starchess/architecture/ml-adjutant.puml)
