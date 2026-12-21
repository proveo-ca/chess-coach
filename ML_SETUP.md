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

The local QA server also runs the trained proposal scorer through WebLLM.
Current Frozen remains the default. The expanded challenger failed the strength gate.
No human WebLLM comparison has started. [ML Adjutant plan](_spec/_plans/PLAN-ml-adjutant.md)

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

## Evaluate plans and train a sequence proxy

Review shows the full-board graph after play. Each 100 points represents one banked mineral.
The graph uses seven fixed components and marks reconstructed balances as estimates.
Single Player shows no position score. Internal forecasts share the same weighted replies
across candidate plans. Compare a forecast with the actual result only after settlement.

Run these commands at the repository root. Set `HISTORY` to a private Review export,
`CANDIDATE` to the training checkpoint and `LEAGUE` to the original four-seat Arena directory
with its manifest and numbered record files. Each command prints its output directory.
Set `CORPUS` to the verified league directory and `TRIAL` to the sequence run's `trial.json`.

```sh
mkdir -p .cache/ml
bun tooling/ml/series/arena-corpus.ts "$LEAGUE" "$CANDIDATE"
bun tooling/ml/series/plan-audit.ts "$CORPUS" "$CANDIDATE"
bun tooling/ml/series/train-sequence.ts "$HISTORY"
bun tooling/ml/series/refine-proxy.ts "$HISTORY" "$TRIAL" "$CANDIDATE"
```

The corpus builder replays both colors. It requires the original model identities,
outcome, history digest and window count for every game. The audit emits a per-turn trace.
Keep these files private. A verified history digest establishes agreement at the final
record. The earlier receipts do not contain individual position digests.

The sequence experiments enable legacy marker handling and report partial games.
The trial uses the oldest training games. Its validation loss covers only representable
prefixes. Imitation rates include all held-out decisions. The proxy ranks up to 48 completed
plans from the beam, then adds unique older proposals to measure coverage up to 256.
The first choice comes from the beam. A full-data refit produces `proxy.json` for the
80-game diagnostic Arena. Keep the trial checkpoint separate for out-of-sample predictions.
Inspect `health.json` for exclusions, loss, coverage and latency, then read `summary.json`
for interactive results. Neither result establishes strength against a human.

[Position evaluation](_spec/ml-live-evaluation.puml) · [Challenger experiments](_spec/ml-challenger.puml)

## Check forecast errors and fork defenses

```sh
bun tooling/ml/series/predict-replies.ts "$HISTORY" "$TRIAL"
bun tooling/ml/series/forks.ts "$HISTORY" "$TRIAL"
```

Both commands use December 2026 games and require the training-only checkpoint
from the same export. The predictor compares two Strategic replies with a mix of
one Strategic reply and one learned reply per hidden-position hypothesis.
It preserves the other Strategic option when the learned reply duplicates the first
or fails admission. Read the held-out promotion counts separately for visible,
remembered and unseen runners. Timing covers the reply generator alone.

The branch runner selects verified positions using visible or remembered threats.
Each time a new defense type becomes available in a game, it compares available
alternatives with the recorded defense. The attacker keeps the same initial queue.
From the next turn a proxy and the experimental defender choose new plans.
The original defense also gets this adaptive continuation. The scores describe
simulated outcomes. Several forks can belong to one game.
Use only `training.jsonl` for learning. Group validation rows by trajectory and ply.

## Calibrate value and train against a population

Set `FORKS` to the completed branch directory and `VALUE` to the calibration run's
`value.json`. Keep each directory unchanged. The trainer checks the branch checksums.

```sh
bun tooling/ml/series/fit-value.ts "$CORPUS" "$FORKS"
bun tooling/ml/series/population.ts "$CORPUS" "$FORKS" "$TRIAL" "$VALUE"
```

The first fit reserves every fifth sorted opening seed. A lower multiclass Brier score
or log loss means better predictions on those games. The ordering check skips tied
outcomes and branches that terminate on the first commitment. It counts correct
preferences among the remaining alternatives.

The population run mixes 112 new games with the training positions and adaptive branches.
It writes a new `value.json`. Its `id` identifies the value weights and `challenger`
identifies the combined model and planning profile. Keep the stage 1 graph unchanged
when comparing calibrations. Use new Arena seeds to measure playing strength.

## Qualify a challenger

Set `PROXY` to the refined full-fit `proxy.json` and `POPULATION` to the population directory.
The following comparison uses the calibration checkpoint before the population refit.

```sh
bun tooling/ml/series/qualify.ts "$HISTORY" "$TRIAL" "$PROXY" "$VALUE" "$POPULATION"
```

The manifest pins 200 new opening positions, 900 paired units, model IDs, a 500 ms
planning limit and acceptance margins before any game starts. The challenger plays
400 games each against Current Frozen and the full-fit proxy, 200 against Strategic
and 100 against Naive. Current Frozen repeats the 700 shared-opponent games.
Use `summary.json` only after both halves of every pair finish without fallback.

Read `direct` as challenger Elo relative to Current Frozen. The other comparisons
measure the difference in game score on identical starts. A draw earns 0.5.
Each bootstrap sample keeps both colors and the matching controls together.
The lower 95% bound must exceed zero for direct Elo and the proxy comparison.
The lower bounds against Strategic and Naive must each exceed −0.05.
The script never replaces shipped weights. Check human transfer separately.

## Screen architectural changes and repeat qualification

Keep the training history and its matching sequence checkpoint together. Set
`PRIOR_POPULATION` and `PRIOR_QUALIFICATION` to the original 112-game population
and 1,800-game qualification directories. Set `VALUE` to the original calibration
checkpoint. Use the training-only sequence for the learner. Reserve the refined
full-fit Human Proxy for diagnostics.

```sh
bun tooling/ml/series/population.ts --retrain "$HISTORY" "$PRIOR_POPULATION" \
  "$PRIOR_QUALIFICATION" "$CORPUS" "$FORKS" "$TRIAL" "$VALUE"
# Set RETRAINED to the new population directory printed above.
pnpm ml:ablate "$HISTORY" "$TRIAL" "$PROXY" "$VALUE" "$RETRAINED"
```

The refit uses 12 fresh training starts, seven opponents and both colors.
It trains for six epochs at a learning rate of 0.0005. The development run
compares six variants on the same 24 new starts and both colors. The highest
score advances to 200 separate qualification starts. The manifest fixes tie order.
Each qualification worker warms up on a training position for up to five turns.
The 500 ms planning deadline applies to every scored turn.

An interrupted gate leaves an incomplete directory. To rerun the whole gate,
set `SCREEN` to the completed ablation directory. The runner rechecks the
manifest, game pairs, model IDs and summary before using the selection.

```sh
pnpm ml:ablate --from-screen "$SCREEN" "$HISTORY" "$TRIAL" "$PROXY" "$VALUE" "$RETRAINED"
```

Read `valid` for game integrity and `strengthPass` for the qualification decision.
The ablation CLI exits with 0 for a strength pass, 1 for a failed run and
2 for valid games that missed the strength thresholds.
The December run produced 168 training, 288 development and 1,800 qualifying games.
The refit raised held-out Brier loss from 0.48025 to 0.48175. Expanded proposals
won the screen with 26 wins, 3 draws and 19 losses. This variant uses the
frozen policy to rank up to 256 proposals, keeping four search slots.

| Qualification comparison | Expanded W/D/L | Frozen W/D/L | Difference and paired 95% interval |
| --- | --- | --- | --- |
| Direct | 194/12/194 | 194/12/194 | 0.00 Elo [−33.06, +33.94] |
| Human Proxy | 325/9/66 | 326/10/64 | −0.375 percentage points [−5.375, +4.625] |
| Strategic | 169/4/27 | 168/6/26 | 0 points [−7.00, +7.25] |
| Naive | 82/4/14 | 76/1/23 | +7.50 points [−3.00, +18.00] |

Only the Naive comparison met its threshold. The complete rerun had zero aborts
and zero fallbacks. The totals exclude an earlier 60-record attempt with two
startup timeouts. Keep the current weights and reserve fresh starts for future
selection. [Challenger architecture](_spec/ml-challenger.puml)

## Provision the WebGPU compiler on Linux

The [MLC provisioning diagram](_spec/ml-mlc-provisioning.puml) covers the reference build.
It reproduces the [Gemma 3 commentary model](https://huggingface.co/NAKSTStudio/chess-gemma-commentary/tree/213c50a408d640c1c20abc8d298c8929534487f6)
used by `apps/chess`. Maia runs through lc0. The StarChess policy and the
Gemma reference use separate build targets in the same private compiler workspace.

Use Linux x86_64 with glibc 2.39 or newer, Bash, Node, Git, curl, GNU coreutils,
util-linux, tar and xz. The locked Conda sysroot requires glibc 2.39.
The build cross-compiles for WebGPU on the CPU. It needs no local CUDA toolkit or GPU.

Run from the repository root. Choose an unused directory under a trusted parent
on a writable, executable volume. Omit the first line to use `.cache/ml/mlc`.
A pre-existing directory must belong to you and have mode `0700`. Keep it at the
same absolute path after installation.

```bash
export MLC_ROOT=/mnt/large-disk/starchess-mlc
export MLC_JOBS=4
pnpm ml:mlc:check
pnpm ml:mlc:download
pnpm ml:mlc:check --ready
pnpm ml:mlc:policy
# Optional Gemma reference build
pnpm ml:mlc:run
```

Without pnpm, use `bash tooling/ml/mlc/mlc.sh` followed by `check`, `download`,
`check --ready`, `policy` or `run`. The preflight checks the filesystem that will hold
the compiler, temporary files, package caches, weights and outputs. If it fails,
choose a larger volume and repeat the commands there. Reduce `MLC_JOBS` to 2
on hosts with less RAM. No command changes your shell startup files or system Conda.

| Stage | Measured disk usage | Free space allowance before starting |
| --- | ---: | ---: |
| Empty workspace through dependency install | 8.04 GiB | 16 GiB and 160,000 inodes |
| Peak sampled during build, including installed dependencies | 9.34 GiB | 6 GiB and 30,000 inodes after install |
| Completed workspace, including caches | 9.33 GiB | Included |
| Gemma output included above | 555 MiB | Included |

The clean run used 127,920 inodes and sampled disk usage about every ten seconds.
Shorter spikes can fall between samples. The allowances include room for temporary
files and build variation. Measure a single root with `du -sh "$MLC_ROOT"` so Conda
hard links count once. A partial install receives credit for cached data.
Rechecking an existing bundle reserves no compilation space.
The figures cover this CPU build with shallow submodules.
CUDA, debug symbols, browser caches and unrelated environments fall outside this budget.

`download` installs a private micromamba environment, Python wheels, Rust dependencies,
the pinned compiler sources and SDK, and a SHA-256 checked model snapshot.
`check --ready` verifies the provisioned inputs. `run` builds the matching TVM FFI,
TVM, MLC and Emscripten runtime, converts the weights, and compiles a WebGPU library.
It validates the configuration, tokenizer files, 218 tensors, seven shards and WASM
before renaming `output.partial` to `output`. Repeat `run` to revalidate an existing
bundle against `output/build.json`. Use a new root if pins change or validation fails.
Two local builds produced matching weight and tokenizer digests. Their WASM
binaries differed, so each build records its own digest for subsequent checks.

The output directory contains `mlc-chat-config.json`, `tensor-cache.json`, the
tokenizer and shards, and `gemma-3-270m-q0f32-webgpu.wasm`. TVM stores the
weights in 511.36 MiB of bfloat16 data on disk. The q0f32 model uses
1,022.71 MiB for parameters at runtime. Keep
`STARCHESS_MLC_WASM` unset for this build. StarChess has a separate policy library.

To test the host scripts against a completed build, run the following from the repository root.

```sh
MLC_E2E_ROOT="${MLC_ROOT:-$PWD/.cache/ml/mlc}" bun --no-env-file --no-install test tooling/tests/mlc-provisioning.test.ts
```

Reference sources include the [MLC revision](https://github.com/mlc-ai/mlc-llm/tree/5e9f6805419a6050e3752092bfafaaf2c568ea9c),
[Emscripten setup](https://llm.mlc.ai/docs/install/emcc.html) and
[MLC compilation guide](https://llm.mlc.ai/docs/compilation/compile_models.html).

## Run the StarChess scorer in WebLLM

`pnpm ml:mlc:policy` uses Bun and the locked Emscripten, TVM and MLC sources.
It compiles the StarChess system library and verifies the frozen policy and value
coefficients. The export writes 85,184 little-endian Float32 parameters
(340,736 bytes), a manifest, tokenizer, config and tensor cache beside
`policy.wasm` under `$MLC_ROOT/starchess`. The complete directory used 3.1 MiB
including intermediate bitcode. Keep it private and outside the app's public files.

WebLLM 0.2.84 runs the scorer through its embedding API. Each sparse row carries
the recipient's state and one candidate. The WGSL kernel returns one scalar.
The CPU still generates legal plans, evaluates replies, applies tactics and
selects the final plan. Both arms use the same learned proposal weights.
[WebGPU architecture](_spec/ml-webgpu-policy.puml)

Install Playwright Chromium with its platform dependencies. For a hardware check,
use a machine where Chrome can acquire a non-fallback WebGPU adapter. Leave
`STARC_SOFTWARE_GPU` unset. Use an absolute `MLC_ROOT` if you override the default.

```sh
pnpm --dir apps/e2e exec playwright install chromium
export STARC_TRIAL_ID="$(pnpm --silent ml:trial:fixtures)"
STARC_WEBGPU=0 pnpm ml:trial:qa
STARC_WEBGPU=1 pnpm ml:trial:qa
```

The fixtures command rebuilds the expanded comparison from the shipped model
without human records. Playwright starts fresh loopback servers on ports 5176
(CPU) and 5177 (WebLLM). The WebLLM run checks the ABI, model identity, exact
Arena actions and score error below 0.0001. It measures three passes of eight
positions per arm separately from the numeric audit. Startup must take less than
4 s and each timed plan less than 500 ms.

For isolated software regression testing on a machine without a GPU, run
`STARC_WEBGPU=1 STARC_SOFTWARE_GPU=1 pnpm ml:trial:qa`. This explicitly enables
SwiftShader in the temporary Chromium process. The December software run matched
all eight plans per arm and audited 96 frozen and 2,048 expanded scores.
Maximum absolute score error was 0.00000085. The device check observed SwiftShader
in both workers. Frozen and expanded p95 planning times measured 28.1 and 108.7 ms
respectively across 24 decisions per arm. Hardware performance remains open.

## Verify host routing and native tooling

Run StarChess on workspace port 5173. For sandbox forwarding, bind Vite to
`0.0.0.0` inside the workspace. Open [StarChess on the host](http://localhost:5174/starchess/).
Host port 5174 forwards to workspace port 5173 for normal play.
Check the mapping on the host. Publish it only if missing.

```sh
sbx port ls codex-adhoc-47c818a4a4
sbx port publish codex-adhoc-47c818a4a4 127.0.0.1:5174:5173/tcp4
```

Use the host Chrome CDP endpoint on port 9222. Run the following from the workspace.

```sh
pnpm ml:infra
pnpm ml:rust build
pnpm ml:rust test
```

The verifier compares the StarChess document and Vite client from both sides.
It reads host responses as data in a fresh browser context. A separate WebGPU
dispatch must return `[7, 10, 13, 16]` on hardware. Readiness fails on a missing
adapter, software fallback, unknown fallback status or routing mismatch.
Check the host's graphics acceleration and `chrome://gpu` when Chrome reports
no adapter. An optional `STARCHESS_MLC` loopback HTTP URL checks WASM format only.
Use the browser trial above to measure inference. The Rust wrapper uses local
Cargo and rustc or the private compiler environment. It keeps Cargo downloads
under `.cache/ml/infra`. [Infrastructure checks](_spec/ml-infrastructure.puml)

## Run the local blinded CPU comparison

Keep the human comparison closed for failed challengers. Set `QUALIFICATION`
to the directory containing the completed Arena manifest for a qualified model.
Use the same training-only sequence checkpoint and value network that generated the challenger.

```sh
bun tooling/ml/series/browser-trial.ts "$TRIAL" "$VALUE" "$QUALIFICATION/manifest.json"
export STARC_TRIAL_ID="$(bun -e 'console.log((await Bun.file(process.argv[1]).json()).ids.challenger)' "$QUALIFICATION/manifest.json")"
pnpm --dir apps/starchess exec vite --mode trial
```

The first command checks both model identities and generates eight paired fixtures under
`.cache/ml/browser-<id>/`. The trial server uses workspace loopback port 5174.
In a sandbox, host port 5174 already points to normal play. Use a browser
on the machine running the trial server to open
[StarChess on the trial server](http://127.0.0.1:5174/starchess/) and choose **Single Player → ML**.
Keep one tab, browser profile, hostname and port throughout the comparison.
Use a dedicated local origin. The UI hides assignments, but developer tools can read the
schedule in local storage. Clearing site data removes the trial record.

The trial shuffles 50 games per model. A refresh resumes the same assignment.
Abandoning a game leaves its slot available. Custom positions and imported games do
not count. Each committed turn records the source, worker time and any Strategic
fallback reason. Older records can lack timings.
Normal play on port 5173 and production builds continue to use Current Frozen.

Single Player shows no trial status or evaluation. [Review](http://127.0.0.1:5174/starchess/review)
shows the count of completed games. Open a replay to inspect its full-board score and
seven components. After 100 completions, Review labels each participating replay and
compares human wins, draws, losses, score, fallback turns and p95 ML time by model. A negative difference
in human score favors the challenger. The 95% interval assumes independent games.
Repeated play by one person can violate that assumption. Keep CPU results separate
from WebLLM qualification and simulated Arena results.

Run `pnpm ml:trial:qa` for automated checks. Human, CPU QA and WebLLM QA use
separate local storage keys. The QA completion test seeds 99 diagnostic records
and plays the final game automatically. It contributes zero human results.
WebLLM runs only in `trial-qa` mode. The local human trial uses CPU inference.

[Trial architecture](_spec/ml-blind-trial.puml) · [Qualification results](_spec/_plans/PLAN-ml-adjutant.md#paired-qualification-on-200-opening-positions)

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
  starchess-ml-opponent.spec.ts starchess-review-turns.spec.ts starchess-evaluation.spec.ts
```

The focused browser tests exercise a worker turn, resume, and Review using isolated game data.
Install Playwright Chromium and its system dependencies for this check. [Browser architecture](_spec/apps/starchess/architecture/ml-adjutant.puml)
