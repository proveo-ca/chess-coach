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
| 4 | Belief-channel parity (observation/feature v2: runner ghosts + confidence, CC posterior, attacker facts, KVS gap) | COMMIT 1 DONE — `chess-coach.observation.v2` + `chess-coach.features.v2` (2,660) landed; the session owns the four folds (`contracts/src/beliefs.ts` + planner-free `@chess-coach/starchess-core/strategic-folds`); runner/coverage source `session.beliefs`; `ladder/memories.ts` deleted; semantics invariants + 5 new belief tests; Rust rebuilt at 2,660. COMMIT 2 (teacher-plan injection) NEXT | — |
| 5 | Small supervised L2 pilot (behaviour cloning) → held-out gate; REINFORCE only on improvement | APPROVED — BC first | fork resolved 2026-12-02 |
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
  roughly 90s per 45-window argmax game. Observation v2 raises the row to
  2,660 (~17% more numbers); re-measure before real campaigns. The gate
  machinery is correct; a fast-path (batch validation or schema pre-check)
  is required before real gate campaigns. Not fixed in this slice.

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
- **R1 flagged for the Commit 1–2 adversarial review:** the KVS `captured`
  estimator reads the opponent's true deployed-material deficit between
  plies — the teacher's existing semantics, mirrored into the observation
  channel for parity. If judged dishonest, the fix belongs in the core fold,
  not the observation channel.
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
