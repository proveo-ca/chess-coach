# PLAN — Level 3 ML runtime: execution loop

Status: **ACTIVE** — iterating the Level 3 roadmap. Stop only at a decision fork
or a command that must run on the host.

Scope: train, freeze, evaluate, and ship weights for the existing ML runtime
(`crates/learning`, `crates/policy-io`, `packages/{contracts,policy,runtime}`).
Later levels stay deferred per [PLAN-later-adjutant-levels.md](PLAN-later-adjutant-levels.md).

## Loop items

| # | Item | Status | Stop type |
|---|---|---|---|
| 0a | Make `fixed-attempt-gpu-owner.test.ts` late-startup abort release the real factory scratch (root cause; no skip) | DONE — phase-aware contract: model inputs release on pre-session failures AND owner-startup-callback failures (`MatchSession.startupOwnerFailure`); once startup succeeds, failed match lifecycles preserve scratch as evidence (training-coordinator contract kept). Files 72/72 green incl. fixed-attempt 4/4 + training-coordinator. | — |
| 0b | Provision the pinned reference worktree (`b4b24148…`) with resolvable workspace deps so `reference-bundles.test.ts` passes under `pnpm ml:test` (explicit root stays overridable) | DONE — worktree + retained dependency bytes provisioned (receipt: `artifacts/ladder/reference-worktree-provisioning.md`); audit gains a digest-pinned dependency allowlist (the retained build's own receipt proves those inputs cannot be git-tracked). File 26/26 green; `ml:test` defaults the root with explicit override preserved. | — |
| 1 | Strength gate + common-parent simultaneous-move arbiter (Elo ± CI, paired colours on held-out seeds, aborts excluded from ratings) | DONE — 51 tests + diagrams; adversarial [HIGH] fixed; spec-keeper list applied; full `pnpm ml:test` **1053 pass / 0 fail** | — |
| 2 | ML evaluation adapter (`mlScript`: frozen weights, `argmax`, fallback disabled while measuring, latency/rejection counters) | IMPLEMENTED — covered by `ladder-ml.test.ts` | — |
| 3 | Teacher-plan coverage probe (Strategic candidates vs ML enumeration, by action family) | IMPLEMENTED — `coverageProbe`/`buildCoverageCorpus` + CLI receipt | — |
| 4 | Belief-channel parity (observation/feature v2: runner ghosts + confidence, CC posterior, attacker facts, KVS gap) | COMMIT 1 DONE — `chess-coach.observation.v2` + `chess-coach.features.v2` (2,660) landed; the session owns the four folds (`contracts/src/beliefs.ts` + planner-free `@chess-coach/starchess-core/strategic-folds`); runner/coverage source `session.beliefs`; `ladder/memories.ts` deleted; semantics invariants + 5 new belief tests; Rust rebuilt at 2,660. COMMIT 2 DONE — action-space injection: `chess-coach.inference.v2` (rows ≤513) + `chess-coach.decision.v2` (`injectedCount`), hoisted teacher probe feeding the ML seat (`LadderRecipientContext.injectedActions`, key-deduped canonical row), runner `injectTeacherOn` reusing the probe for decisions, optional record provenance `actionSet`, committed-plan coverage stats, CLI `policy-argmax-synthetic-injected` + agreement `--budget`. Frozen `ladder-game.v1` records still decode (new fields optional). | — |
| 5 | Small supervised L2 pilot (behaviour cloning) → held-out gate; REINFORCE only on improvement | **RUN ×2 (both official contracts) — verdict: P1 fail / P2 fail / P3 off both times, decisively.** Run 2 (lr 0.001): agreement CI 0.000, 0/636 training agreement — the linear-regime step is inert. Run 3 (lr 0.05, operator option 2, `c525ec0ce`): **real movement** — 71/636 training agreement, objectives falling, held-out CI 0.097 — but below the 0.30 bar; P2 unchanged (trained = untrained Elo exactly). P3 off, REINFORCE withheld, item 6 blocked. The binding constraint is measured to be the **representation, not lr**: the 2,068 shared state features swamp the 592 action features, so candidate rows are nearly indistinguishable to the hidden layer (probe: fresh-window 0/8 at every tested lr; Adam measured worse and reverted). **Next fork: feature-layout v3 — rescale the action-feature block relative to state.** | fork: representation |
| 6 | Checkpoint promotion by held-out strength (replace unconditional master-101 primary) | PENDING 5 | — |
| 7 | Product path (`AdjutantKind "ml"`, third New Game row, shared adapter, fallback surfaced in diagnostics) | PENDING 1–6 | fork: browser transport |
| 8 | Packaged-artifact proof (complete app match + held-out paired ladder, same model hash and feature/enumeration versions) | PENDING 7 | host: real-Chrome e2e |

## Resolved forks

- **Training signal (2026-12-02):** behaviour-clone Strategic first; REINFORCE
  only if the held-out strength gate improves. This supersedes the earlier
  no-imitation decision.
- **Rust venue (2026-12-02):** provision the pinned toolchain in the VM via
  mise (user-approved). Docker + sbx VRAM access is confirmed working, so later
  GPU training is not blocked on hardware reachability.
- **C linker (2026-12-02):** rootless mise provision of `core:zig@0.15.2` as
  the CPU C linker — the repo's retained precedent ("restored Zig 0.15.2 CPU
  linker"). No sudo, no apt, no system change; the existing Bun shims
  (`zig-cc.ts` / `zig-cxx.ts` / `zig-ar.ts`) drive it.

## Standing host-command queue

1. **Outstanding — WebGPU capability probe on accessia**: run
   `bun cdp-webgpu-probe.mjs http://127.0.0.1:9222` per
   `artifacts/host-cdp-probe-1/HOST.md`; return the JSON output.
2. **Done — Rust native path verified in the VM.** `core:zig@0.15.2`
   (rootless mise, repo-local cache) + the retained Bun shims link the gnu
   host target. `cargo test --locked --offline -p chess-coach-learning` passed
   all 22 tests, including both 2,335-coordinate finite-difference sweeps.
   Command env mirrors the retained CPU-build receipts (CC/CXX/AR +
   `CARGO_TARGET_..._LINKER` = zig shims, offline, jobs 2).

## Measured findings (from this loop)

- **Coverage corpus measurement (2026-12-02, corrected):** the first
  strategic-vs-strategic harvest (CLI `coverage --games 1 --seeds 1
  --max-windows 2`, 4 positions) was **tainted by an adversarial-review [HIGH]
  fix** — the harvested teacher context closed over the end-of-game bank, not
  the at-window bank. After the fix (value-captured bank per window), the
  same corpus measures **276 teacher plans, exact coverage 0.507, signature
  coverage 1.000**: every teacher FAMILY is reachable in the ML action set,
  but only ~half the exact plans are. This materially strengthens the case
  for teacher-candidate injection or action-space revision before BC.
  Receipt: `artifacts/ladder/coverage-e2e/report.json`.
- **Canonical-opening teacher coverage (2026-12-02):** the strategic teacher's
  committed opening plan (`deploy n@d1 (B)` + `classical d2→d4 (C)`) is NOT in
  the ML enumerated action set — enumeration stops at `capacity` (512
  candidates) with 101 same-family (`deploy:B+classical:C`) alternatives.
  Exact coverage is therefore below 100% before any training; the
  inject-teacher-candidate vs redefine-action-space decision (item 4) has its
  first data point. Receipt: `artifacts/ladder/debug-canonical-coverage.stdout`;
  pinned in `ladder-ml.test.ts`.
- **Adapter request cost (2026-12-02):** `encodeScoreRequest` zod-validates
  ~512 × 2,271 floats (~1.16M numbers) in ~2s per window, synchronously —
  roughly 90s per 45-window argmax game. The gate machinery is correct; a
  fast-path (batch validation or schema pre-check) is required before real
  gate campaigns. Not fixed in this slice.
- **Adapter request cost re-measured at v2 (2026-12-02):** receipt
  `artifacts/ladder/debug-request-cost.stdout` — `encodeScoreRequest` at
  512 × 2,660 = 1,361,920 values measures **~1.4s encode-only** (~2.79MB,
  under the 8 MiB cap; 513 injected rows identical). `decodeScoreResponse`
  re-parses the request a second time, so a full window round-trip stays
  ~2.8s — the deferred fast-path (skip the response-side re-parse, batch
  validation) remains the prerequisite for real BC campaigns (item 5). The
  agreement CLI now takes `--budget` (default 10000) for the same reason the
  gate did.
- **Adapter fast-path LANDED (2026-12-02):** `encodeScoreRequest` now
  validates the header through zod and the 1.36M-value array through a tight
  finite/bounds loop with `scoreRequestShape`-identical semantics (parity
  test-pinned in `inference.test.ts`; the zod schema stays the canonical
  contract); the new `encodeScoreRequestChecked` returns the wire bytes plus
  a `ScoreRequestIdentity` handle, and `decodeScoreResponseFor` matches the
  response against it with no second full request parse. All three hot
  consumers migrated (mlScript, PolicySession, NativeLearner); the defensive
  `decodeScoreResponse` remains for general callers. Receipt re-measured:
  **encode ~19ms, identity decode ~1ms vs the old defensive re-parse
  ~1.4s — a full-candidate window round-trip falls from ~2.8s to ~20ms**.
  Real BC campaigns (item 5) are now adapter-feasible.
- **BC pilot architecture notes (2026-12-02, per the architect's ruling):**
  the learning channel's `acknowledge` pins `selected ≤ 511`
  (`learning-channel.ts:14`) — the frozen protocol cannot acknowledge a label
  on the injected 513th row, so **BC labels are covered windows only**
  (~50% of the corpus, skipped-not-covered windows receipted; the injected
  row remains an evaluation-only mechanism). Training logits come from a
  per-window `policy-score` one-shot (bit-identical forward to the channel,
  ~6× faster than a channel exchange); the journal's `uniform` is engineered
  as the midpoint of the teacher row's CDF interval so every `mode: "sample"`
  field is a fact (disclosed in the predeclaration, test-pinned via
  `selectedIndex`); `samplingBefore = samplingAfter` marks that no draw
  occurred. One `NativeLearner` per episode (no LearnerPair — nothing to
  cross-verify in a single trusted driver), fresh process per episode,
  ≤64 windows each. Seed discipline: train `100..139` (hard floor guard),
  held-out `0..19`. The learning-channel frame's ~1.4s zod tax per exchange
  is the campaign's dominant cost; the remedy (fast-path the learning frame
  like inference was) is a **protocol change — deferred, flagged as the
  single highest-leverage follow-up if BC passes**.
- **BC pilot measured findings (2026-12-02):**
  1. **Burn record bytes are not spawn-deterministic**: two
     `initial-record` spawns with the same seeded device produce different
     bytes while the parameters are identical (identical training
     objective, identical `parameterSha256`, identical logits through
     `policy-score`). Record SHA identity pins within a run only;
     **parameter identity (`parameterSha256`) is the durable cross-run
     identity** — the e2e rerun-equality asserts on it, and receipts carry
     both. Every existing consumer compares a record to itself, which is
     why this was never observed before.
  2. The micro e2e campaign (4 covered windows, 1 episode) trains honestly
     and barely moves the zero output head — untrained and trained Elo are
     identical; P1/P2 fail at the default bars as expected at that scale.
     The official run is the predeclared 40×≤32.
  3. **Disk housekeeping**: the dedicated project volume (49G) filled to
     100% from ~36G of gitignored `_work/gpu-owner-recovery/scratch/`
     accumulated across closure/reference battery runs — an ENOSPC cascade
     through the coordinator/gpu-job/closure suites. Cleared; re-run green.
     Clear that scratch between heavy battery runs.
- **BC pilot review round (2026-12-02): adversarial + security — READY TO
  MERGE: no → all findings addressed.** The official campaign's first launch
  **crashed at train seed 106** with `SC_BASELINE_FEN` — root cause (found by
  bounded debug replay, `artifacts/ladder/debug-bc-{harvest,raw-replay,ab}.ts`):
  **two `addScAction` exports with different admissions**. The naive and
  strategic adjutants committed plans through the laxer `commands` gate
  (baseline + vacancy, no native-classical shape resolution), while every real
  consumer (runner, settle, host) validates through the `engine` gate — so the
  teacher could emit engine-illegal plans (a deployed bishop asked to move
  straight down a file). **Fixed at the root: both adjutants now commit through
  the engine admission** (`ai/adjutant.ts`, `ai/strategic/orchestrator.ts` —
  the retry loops now do their intended first-engine-legal job). All 40
  predeclared train seeds sweep clean (`debug-bc-seed-sweep.stdout`:
  failures=0/40); core 432 + arena 24 + app 790 + full `pnpm ml:test` green
  after the teacher-semantics change.
  Review fixes landed: harvest tolerance (an admission failure now skips +
  receipts ONE game, `skippedGames` — defense in depth on top of the root
  fix; the vestigial `teacherNullWindows` field replaced); held-out seeds
  enforced below the train floor (disjointness is now a guard, not a
  comment); non-empty out dirs refused (receipt generations can never
  interleave — also closes the pre-existing-scratch, stale-failure.json and
  mode-on-recreate findings); every phase failure routes through
  `failure.json` with its phase label; a per-window child kill budget in
  `CheckpointScorer` (a hung `policy-score` dies with the window, not the
  old 1h backstop); initialize output bound; CLI seed/units caps;
  decisive-fail exit precedence + verdict wording in `p3.reason`; the
  `reinforceTrigger` typo; the diagnostic `verdict.json` stamped
  `diagnostic: true`; empty-corpus guard; per-window label-refusal
  tolerance with total-refusal failure; numeric episode order; the
  tautological assert removed; covers lists + spec index gained the two
  test files. Deferred with reasons: harvest double-filter O(n²) (benign at
  pilot scale), scratch TOCTOU (accepted-risk — write access to out already
  implies dev-equivalent rights; rerun determinism detects post-hoc).
  Post-fix verification: `ml:test` **1075/0**, e2e micro campaign green
  (receipts regenerated under the engine-gated teacher), `ml:typecheck`
  PASS, `plantuml -checkonly` exit 0.
- **Official BC campaign run 1 (2026-12-02, superseded by a machinery bug,
  then rerun):** exit 2 with P1/P2 INCONCLUSIVE — the gate phases had passed
  `games: 1` with the 20-seed table, but `schedule()` treats `games` as the
  TOTAL paired-unit count, so each gate played one unit on seed 0 (2 records:
  P1 22 < 200 decision windows, P2 1 < 20 finished units). Fixed
  (`28b15d17c`: `games: heldOutSeeds.length`) and rerun. The training phase
  itself ran clean and is provably sound: 40 episodes, 636 covered windows, 0
  label refusals, intact record chain, nonzero gradients, 40 distinct
  checkpoints.
- **BC measured result at the predeclared scale (2026-12-02):** **the
  training does not move the policy meaningfully.** Every episode objective
  sits at uniform level (windows × ln 513 + L2 — e.g. 18 windows → 112.23),
  and **argmax agreement with the teacher is 0/636 across all 40 episodes**.
  The learning is real (distinct parameter hashes, nonzero PG) but tiny: the
  frozen learning contract (lr 1e-3, ONE summed-gradient SGD step per
  episode, ≤64 windows) is calibrated for REINFORCE-scale returns, not for
  513-way cross-entropy — 40 steps at that size leave the softmax
  indistinguishable from uniform, so the predeclared P1 bar (0.30) is
  unreachable at this scale no matter the window count (even the 64×64 CLI
  ceiling is ~6× data at the same lr). The verdict machinery is working
  honestly; the bottleneck is hyperparameters, not code. The rerun with the
  gate fix should return a DECISIVE P1/P2 fail on this evidence — a
  legitimate pilot outcome that blocks REINFORCE and item 6, per the
  predeclaration.
- **Official BC campaign run 2 (2026-12-02) — THE PILOT VERDICT:** exit 1,
  **P1 fail / P2 fail / P3 off**, all decisive. P1: held-out agreement CI
  upper bound **0.000 < 0.30** (statistic 0 over 40 finished gate units —
  the trained argmax picks the teacher plan on zero held-out windows,
  mirroring the 0/636 training argmax). P2: CI upper -882.73 ≤ -100,
  "proven below the bar" — and trained = untrained = injected-diagnostic
  Elo **exactly** (-882.7303504127399 in all three runs): the trained
  checkpoint plays indistinguishably from the initial record, hint or no
  hint. The gates ran the full intended scale this time (40/40 finished
  units; agreement gate 224s, strength gates ~167s each, ~1h total wall).
  Receipts: `artifacts/ladder/bc-pilot/{summary,corpus,predeclaration}.json`
  + `episodes/` + the three gate dirs + the diagnostic. The pilot did its
  job: it measured honestly, failed its predeclared bars, and gates
  REINFORCE (P3 off) and item 6.** The operator fork is now live — see the
  item-5 row.
- **Operator option 2 applied (2026-12-02, commit `c525ec0ce`): learning
  rate 0.001 → 0.05, measured first.** The probe ladder
  (`artifacts/ladder/debug-bc-lr-probe.{ts,stdout}`): at lr 0.001 the summed
  step is linear-regime and **argmax ordering is lr-invariant** there (the
  teacher logit moves ~2e-5; only memorized windows flip); an **Adam variant
  measured WORSE** (0/6 vs SGD's 2/6 trained-window flips — fresh-per-episode
  moments amplify noise rows equally) and was fully reverted;
  lr 0.05 enters the nonlinear regime (~1.6e-3 logit shifts/episode). The
  deeper structural finding is receipted: **the 2,068 shared state features
  swamp the 592 action features — all 513 candidate rows are nearly
  indistinguishable to the hidden layer, so the mean-row gradient drag beats
  the teacher's own term even on memorized windows** (probe fresh-window
  agreement 0/8 at every tested lr).
- **Official BC campaign run 3 (2026-12-02) — lr 0.05 verdict: P1 fail /
  P2 fail / P3 off, decisively, WITH real movement.** The lr lever moved the
  needle where 0.001 could not: **training argmax agreement 71/636 (11.2%,
  was 0/636)**, episode objectives actually falling (112.2 → 38.1/63.4 by
  the late episodes, was stuck at uniform level), and **held-out agreement
  CI upper bound 0.097 (was 0.000)** — nonzero generalization, below the
  0.30 bar. P2 unchanged: trained Elo identical to the untrained floor
  (-882.7304 exactly, hint or no hint) — the 11% argmax agreement does not
  yet change game outcomes vs the strategic baseline. P3 stays off;
  REINFORCE withheld; item 6 blocked. The measured trajectory (lr ×50 →
  CI 0→0.097) plus the structural finding point at the representation as
  the binding constraint, not further lr: **the next fork is a
  feature-layout change (v3) — rescaling the action-feature block relative
  to the shared state block — a representation-contract change with
  Rust/TS/spec/receipt updates.** Receipts: `artifacts/ladder/bc-pilot/`
  (the predeclaration now discloses the learning contract: sgd / 0.05 /
  summed CE + L2).

## Verification record (2026-12-02)

- Ladder slice: 51/51 Bun tests + `ml:typecheck` PASS; both new diagrams
  `plantuml -checkonly` PASS; core 432 + arena 24 vitest PASS (untouched-code
  regression); Rust `chess-coach-learning` 22/22 PASS in this VM (Zig CPU
  linker); `chess-coach-policy-io` bins + examples built offline with the
  retained shims.
- Full `pnpm ml:test` run 1: 1047 pass / 6 fail. Four failures were the
  unbuilt `target/debug/examples/initial-record`; after
  `cargo build --examples` the native e2e trio passes 4/4. Run 2:
  **1051 pass / 2 fail** — the two remaining are exactly the pre-existing
  findings below, and all 51 new ladder tests pass inside the full suite.
  Post-adversarial-fix run 3: **1051 pass / 2 fail**, unchanged — the [HIGH]
  coverage fix and the LOW fixes hold across the full suite. Final
  post-migration run 4: **1053 pass / 0 fail** — both user-directed test
  fixes in, spec-keeper prose migration applied, full suite green.
- Commit 1 (belief-channel parity) verification (2026-12-02): `ml:typecheck`
  PASS; full `pnpm ml:test` **1058 pass / 0 fail** (1053 baseline + 5 new
  belief tests: session/host fold parity, observation-channel parity, seed
  projection, opened-no-chip purity + settle-exactly-once, fog-honesty
  rejections); core 432 + arena 24 vitest PASS; Rust learning + policy-io +
  gpu-owner suites PASS at `chess-coach.features.v2` / 2,660 with bins +
  examples rebuilt offline (finite-difference sweeps now 2,724 coordinates;
  receipts under `_work/gpu-owner-recovery/runs/{cpu-policy,owner}-v2-features/`);
  `plantuml -checkonly` PASS on `observations.puml` + the five
  dimension-touched diagrams. Receipts re-measured under v2 and copied to
  `artifacts/ladder/{coverage,agreement,selfcheck}-e2e-v2`: coverage still
  276 plans / exact 0.507 / signature 1.000 (the teacher reads the same
  belief objects, so its plans are unchanged; observation digests are new).
- Commit 1 architecture notes (2026-12-02): the four cross-ply folds moved
  from the deleted `packages/runtime/src/ladder/memories.ts` into the
  session (`contracts/src/beliefs.ts`) with a planner-free core export
  (`@chess-coach/starchess-core/strategic-folds`), so both worker closures
  carry the belief kernels but never the resolver or the adjutant planner
  (closure guards updated and green). The session also folds prologue OPEN
  transitions that the old runner-only fold path skipped — a fidelity
  improvement matching the folds' documented per-ply discipline. The
  reference worker frames seed beliefs (the retained challenge protocol
  carries no cross-ply memories). The memory windows
  (`RUNNER_MEMORY_FLOOR`, `ATTACKER_MEMORY_TURNS`) moved to
  `rules/constants.ts`, reachable via `engine/constants`, so observation
  semantics imports no core root and the first-party policy boundary
  stays minimal. `native-reference-proof.json` fingerprints regenerated at
  observation v2; the native-learner wrong-version negative now fails at
  the TS contract layer, so that test pins identity failure instead.
- **Official BC campaign run 4 (2026-12-02) — features v3 (action ×3.5) at
  lr 0.05: P1 fail / P2 fail / P3 off — the encoding×lr product OVERSHOT.**
  Training argmax agreement collapsed to 17/636 (2.7%, was 71/636 at v2+0.05),
  held-out CI upper fell to 0.017 (was 0.097), and the late-episode objectives
  EXPLODED past uniform level (185/280 vs ~118 for a 19-window episode) — the
  ×3.5 action signal at the incumbent lr is ~3.5× run 3's effective step and
  saturates the softmax on wrong rows. The two operator-approved levers
  (encoding scale, lr) MULTIPLY; run 4 receipted the overshoot.
- **Run 5 predeclared (2026-12-03): v3 at the step-matched lr 0.014**
  (0.05/3.5) — holding the effective action-signal step at run 3's best point
  under the new encoding so the encoding's contribution is attributable:
  if CI(0.014, v3) > 0.097 the mass equalization adds beyond step size; if
  ≈ or below, run 3's 0.097 is this architecture's honest ceiling at any
  effective step. Commit `cb00c183d` + the lr pin move (episode.rs 0.05 →
  0.014, exact test pins rederived, learning.md records the three-point
  trajectory, manifest + bridge rebound).

- **R1 flagged for the Commit 1–2 adversarial review:** the KVS `captured`
  estimator read the opponent's true deployed-material deficit between plies —
  the teacher's existing semantics, mirrored into the observation channel for
  parity. **RESOLVED 2026-12-02:** the adversarial review judged it dishonest
  fog, and the fix landed in the core fold as pre-agreed — `captured` now
  counts only enemy deaths the side witnessed (`witnessedEnemyKillValue` in
  `witness.ts`: our own shot, our own mine, or a death on a lit/revealed
  square — the recipient ledger's own gate). All three hosts (contracts
  session fold, arena `runMatch`, app `SingleScreen`) now fold KVS with the
  settle witness; the true-material reads and `KvsState.lastDeployed` are
  gone. Teacher semantics change with it — both read the same fold, as
  accepted.
- Commit 2 (action-space injection) verification (2026-12-02): `ml:typecheck`
  PASS; full `pnpm ml:test` **1063 pass / 0 fail** (1058 + 5 new injection
  tests: 513th-row argmax, covered-plan dedup, runner hoist+stamp, committed
  coverage separation, CLI injected agreement); Rust learning + policy-io +
  gpu-owner suites PASS at `chess-coach.inference.v2` / 513 rows (bins +
  examples rebuilt offline; max-row tests moved to 513, shape rejection to
  514); core 432 + arena 24 vitest PASS; `plantuml -checkonly` PASS on
  `ladder-runtime`, `ladder-gate`, `policy-io`, `learning` diagrams.
  Receipts: `artifacts/ladder/agreement-injected-e2e` (2 records,
  `actionSet: enumerated+injected`, 3 of 4 windows carried the injected row,
  hash scorer exact agreement 0 as expected) and fresh
  `artifacts/ladder/{coverage,agreement,selfcheck}-e2e-v3`.
- **Commit 2 measured finding (2026-12-02):** the mini corpus's committed
  teacher plans measure **exact 0.500 enumerated** (2 of 4 beyond the
  capacity cut) and **1.000 under injection by construction** — the receipt
  line `committed=4 committed-exact=0.500 committed-with-injection=1.000`.
  The full-candidate-list exact coverage stays 0.507; injection closes the
  committed-plan half of the gap the BC gate needs, without widening the
  enumeration (capacity enlargement and family-only were rejected).
- Commit 2 architecture notes (2026-12-02): the runner hoists ONE strategic
  probe per window for injected seats (probe rng stream, parent-validated
  before injection so an inadmissible plan is never offered) and reuses the
  same run for decision entries — probed non-injected seats keep the old
  post-plan probe. `mlScript` canonicalizes the engine action into the
  strict candidate shape with planKey identity asserted (the wide engine
  input type is not the candidate type); the row is deduplicated against
  enumerated keys. The match-path decision journal moved to
  `chess-coach.decision.v2` with `injectedCount: 0` (the product path does
  not inject yet — item 7); `policy-session` and `native-learner` send
  inference v2. The agreement CLI gained `--budget` (default 10000) because
  v2 full-candidate request validation exceeds the runner's old 2000ms
  default (the runner default moved to 10000 with it).
- **Adversarial review of Commits 1–2 (2026-12-02): READY TO MERGE: no →
  all findings addressed.** [HIGH] 1 — `CCIntel`'s Set/Map belief state made
  `GameSession` non-JSON-round-trippable and broke every live journal
  validator outside `ml:test`'s coverage (campaign-evidence 41/90,
  qualification-packet 2/12, qualification-evidence 27/267). Fixed at the
  root: `CCIntel.excluded/dist` are now canonically-sorted JSON-native
  arrays (`ccIntel.ts`), `campaign-evidence`'s session key list gained
  `beliefs`, and the reviewer's repro now round-trips true. [HIGH] 2 — the
  offline qualification toolchain still spoke the dead v1 wire; every pin in
  `artifacts/training-functional/` moved to inference.v2 / features.v2 /
  2660 / decision.v2 (evidence checker, packet mock, operator configs,
  bounds math), and the native-comment-bridge re-bound to a fresh pinned
  manifest at `_work/gpu-owner-recovery/runs/native-source-v2-features/`
  (regeneration script + receipt retained; the 14 legitimately-evolved
  source paths are named in `command.stdout`; historical manifests and
  receipts untouched). [MEDIUM] 3 — R1 judged dishonest; resolved above.
  [MEDIUM] 4 — injected games are one omniscient hint per window; the
  disclosure is now in `representation.md` and this tracker. [MEDIUM] 5 —
  the engine-plan → strict-candidate contract is now validated inside the
  probe (`candidate-row.ts`, degrades to no-injection, never a crash) AND
  pinned receipt-level: the coverage corpus validates every committed plan
  (`committed-rows=4/4`) and `committed.injectableRows` lands in the report.
  [LOW] 6 — a hoisted probe attempt (success or failure) is never re-run.
  [LOW] 7 — `provenance.actionSet` is a per-record fact (a row was actually
  offered), not a config echo. [LOW] 8 — the by-construction label kept its
  honest wording. [LOW] 9 — the runner's default ML budget moved to 10000ms.
  [LOW] 11 — false positive (the gate section already documents `--budget`);
  its stale wording was refreshed instead. [LOW] 12 — `--baseline` now
  rejects synthetic ids on both gate and agreement. [LOW] 10 — receipts,
  closure metafiles and debug scripts committed with this fix set. The one
  remaining battery failure is environmental, not from this diff:
  `jssha-archive.test.ts` needs the gitignored
  `scratch/reference-prep-1/raw/jssha-3.3.2.tgz` bytes that only exist on
  the original acquisition host.
- Adversarial-review-fix verification (2026-12-02): `ml:typecheck` PASS; full
  `pnpm ml:test` **1063 pass / 0 fail** with the witnessed-KVS semantics
  (coverage/agreement receipts re-measured: the mini corpus's teacher plans
  are unchanged — captured stays 0 through those windows — 276 plans, exact
  0.507, committed 4 / exact 0.500 / rows 4/4); core 432 vitest PASS; arena
  24 PASS (kvs test rewritten to the witnessed semantics); app 790 PASS +
  `tsgo` typecheck + css-layout ok (the app host now folds KVS with the
  settle witness, matching the arena and the session); the full
  `artifacts/training-functional` battery **988/989** (only the environmental
  jssha scratch failure remains); session JSON round-trip verified true on
  initial and settled states.
- **Spec-keeper pass over Commits 1–2 (2026-12-02): two verification reds found
  and fixed.** [BLOCKER] the pushed Commit 1 missed
  `crates/learning/src/batch.rs` `STATE_FEATURES` (still the 2271-era 1679);
  now 2068 (32×64 + 20) — Rust learning suite re-run green at the corrected
  constant, the `workspace-integration` layout pin passes, policy-io bins
  rebuilt, and the native-source-v2-features manifest regenerated + rebound
  (`b11dbb28…`). [HIGH] `workspace-integration.test.ts` still pinned the bare
  `ml:test` command; the pin now matches the reference-root-prefixed script.
  Ten spec truths repaired: `representation.puml` state planes/scalars (32/20),
  `policy-io.md` (features.v2, 2660, inference.v2, 1–513), `architecture.md`
  (four 2271/512-era lines), `learning.md` (2,660; 1–513 incl. the injected
  row), `learning-runtime.md`/`.puml` (85,184 trainable coordinates, 2,724
  sweep coordinates, i=0..2659), `observations.md` (observation v2 + the
  belief-invariants bullet), `candidate-generation.md` (dropped the dead
  features.v1 keep), the two strategic-architecture/promotion-defense cadence
  notes + arrows (kvs folds on the settledResolves witness; new N_KVS
  witnessed-only note), `cc-focus.puml` (sorted-array excluded, refreshed
  line pins), `policy-runtime.md` (v1-wire profiling figure marked
  historical), `representation.md` (kvsCaptured witnessed-only clause).
  `_spec/.spec-index.json` + the ladder-gate covers list gained
  `plan-key.ts`. The 17-span REQUEST TO BUILD — REMOVE MIGRATED PROSE list
  applied verbatim (reasoning now lives in six diagram notes:
  ladder-runtime ML note, ladder-gate COV note, observations BELIEFS note,
  strategic-architecture N_KVS, promotion-defense N_CADENCE, cc-focus);
  every SPEC pointer, one-line label and test-enforced invariant doc kept.
  Post-application verification: `plantuml -checkonly` exit 0 on the eight
  touched diagrams, `ml:typecheck` PASS, full `pnpm ml:test` **1063/0**, core
  432 + arena 24 + app 790, native e2e trio 4/4.
- Pre-existing environment findings (not slice regressions; files untouched
  by this loop): (1) `fixed-attempt-gpu-owner.test.ts` "late startup
  emission" fails even in isolation on this VM — leftover
  `/tmp/episode-model/attempt-gpu-attempt-0` after abort cleanup;
  (2) `reference-bundles.test.ts` needs `CHESS_COACH_REFERENCE_ROOT` at a
  provisioned worktree of pinned commit `b4b24148…` — a detached worktree
  from this git store reaches 25/26; the final bundle-build test needs that
  worktree's `node_modules` provisioning (a retained HOST artifact per the
  readiness docs).

- Spec-keeper pass (2026-12-02): applied verbatim — 3 SPEC-pointer
  corrections (`schedule.ts`, `ladder-schedule.test.ts`, `record.ts` now own
  `_spec/ladder-runtime.puml`), covers comments aligned one-line-per-index
  entry, BOOT role corrected to `<<app>>`, the full abort taxonomy and
  CLI exit-code semantics added, 12 REQUEST-TO-BUILD prose blocks migrated
  into the two owning diagrams (notes added for MEM/SNAP/RUN/ML/COV;
  OPEN/REC/SCHED/BT/BOOT/GATE/DEC/CLI labels extended), and the
  REMOVE-NOW block deleted. Post-migration: `ml:typecheck` PASS,
  `plantuml -checkonly` both PASS, ladder suite 51/51 PASS.
- Adversarial review (2026-12-02): **one [HIGH]** — the coverage corpus
  teacher context captured the end-of-game bank — **fixed** (value-captured
  at-window bank), coverage tests re-run green, and the tainted receipt
  re-measured (see the corrected corpus finding). All other findings were
  [LOW]; addressed in the same pass: order-insensitive bootstrap (canonical
  unit sort), gate/rating abort-rate denominator alignment with documented
  precedence, `abort⇔status` record refine, CLI usage errors throw instead of
  `process.exit`, `--split train` seed labeling, agreement candidate abort
  rate, orphan-plan note, budget-default rationale, teacher-list truncation
  field, and total plan keys for future action fields. Reviewer verdict after
  the fix scope: all remaining findings [LOW], READY TO MERGE conditional on
  the [HIGH] fix — which is now applied and verified (51/51 + typecheck).
- Adversarial scope note: `apps/e2e/scripts/cdp-webgpu-probe.mjs` and
  `artifacts/host-cdp-probe-1/` are the earlier user-approved CDP probe
  workstream, not ladder-slice work; they remain declared pending the
  outstanding WebGPU host command.

## Loop rules

- Legality stays with `addScAction`; models only rank candidates.
- Observations stay recipient-local; no hidden-state leakage into features.
- Aborted games never count as rating draws.
- No long campaign runs before the strength gate exists and passes on frozen baselines.
- Each slice is verified before the next item starts.
- Implementation and verification use only Rust and Bun; no Python tooling.
