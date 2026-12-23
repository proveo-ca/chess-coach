# PLAN — Formal verification of the StarChess engine in F*

**Proposed architecture.** Start with an executable F* reference model of simultaneous gas movement. Keep TypeScript authoritative while the model grows to cover a full turn. Decide whether to ship extracted code only after measuring compatibility and cost on each target.

The first milestone is a proof that two opposing Marines reaching the same vacant square die together, for either color and either gas phase. In B, that collision cancels the dead Marine's queued classical continuation and leaves unrelated orders intact.

## Where the rules come from

Use the [gas interaction matrix](../packages/starchess-core/gas-phase-vacancy.puml), [planning rules](../turn-planning.md), [classical combat](../classical-resolution.md) and [turn composition](../turn-resolution.md) as the rule contract. Tutorials give examples a player can reproduce. A replay supplies a starting position and orders. Its recorded outcome can contain the very defect under investigation.

When these sources disagree, reduce the position to the smallest example that preserves the disagreement. Record the intended outcome and its rationale in the relevant rule diagram. Add a failing regression before changing the implementation. Leave disputed rules such as [siege fire through a Command Center](PLAN-sieged-king-intercept.md) outside the claimed proof scope until the Executor settles them.

## First proof from a real game

Use [turn 3 of the Marine collision replay](../../packages/starchess-core/src/__tests__/marine/marineGasCollision.test.ts). White queues an Extra Step from d5 to d6 and a classical continuation. Black queues an Extra Step from d7 to d6 and moves its Command Center from e8 to f7.

| Checkpoint | Required observation |
|---|---|
| Before B | Two distinct Marine identities can reach vacant d6. |
| Movement in B | Both Marines die in one contact group. Neither occupies d6. |
| After B | d5, d6 and d7 are empty. Neither Marine leaves a spent-gas marker. |
| Handoff to C | Discard White's continuation. Retain Black's e8 → f7 order. Stage 1 stops here. |
| C settlement | The black Command Center reaches f7. Stage 4 checks this result. |
| Reflected position | Exchange colors and reflect ranks. The same physical result follows under that transformation. |

Generalize the example over valid boards, both phases and any reachable vacant meeting square. State the postcondition at the movement boundary. A later deployment can legally occupy that square. For F, use the actors' actual surviving positions after C.

Write the contact rule independently of the implementation's iteration order. Compute both claims from one pre-contact board, then commit the casualties together. For an isolated contact, prove that every square outside the two origins and the meeting square keeps its previous occupant.

Use two independent negative controls. Give the verifier a test implementation where the first Marine survives and require rejection of the casualty lemma. Separately, inject that incorrect outcome into a copy of the TypeScript result. The comparison runner must flag the first divergent phase against the verified reference. Extract only the verified model.

### Stage 4 witness · crossing paths and a cancelled siege

Vermeer replay `sc-mxzf5oqz-s1uln94`, turn 8 → 9, exercises a collision on a square
**neither player targeted**. The [TypeScript witness](../../packages/starchess-core/src/__tests__/collision/collisionRaces.test.ts)
includes the queued position. The [movement clock](../packages/starchess-core/move-timing.puml)
charges both sliders two ticks per step, including a diagonal step.

| Phase | Blue | Red |
| --- | --- | --- |
| B | Tank waits on g6 | Command Center deploys a Marine from e8 to e7 |
| C intent | Tank g6 → g7 → g8 | Mecha f8 → g7 → h6 |
| C tick 2 | Tank enters g7 and dies before g8 | Mecha enters g7 and dies before h6 |
| F | The dead Tank cannot enter siege mode | The e7 Marine survives and e8 retains the spent marker |

**Proposed F* lemma.** For two surviving opposing non-CC sliders whose first contact
is simultaneous entry onto the same vacant intermediate square, truncate both paths
at that tick. Remove each identity exactly once. Leave the contact square empty.
The collision itself emits no ordinary attack. No later order can run on behalf of a
dead identity, even if a new unit occupies its square. This contact preserves unrelated
B effects and both CC health totals.

Check the reflected position with colors exchanged and vary the interleaving of
the two queues while preserving each side's order. As a negative control, use the
existing a4 → h4 and d8 → d1 crossing. One slider leaves d4 before the other arrives.
Reject a model that checks only shared destinations or only geometric intersection.
The tests exercise these examples. The general lemma still requires F* verification.

### Stage 4 witness · Tank siege ownership after capture

Use the [queued position and four cases](../turn-resolution.md#vermeer-h8-regression) from Vermeer
`sc-mxzg9o63-tglb8d8`, turn 24 → 25. Check the [C → F handoff](../packages/starchess-core/submit-turn-activity.puml)
before comparing final boards. Check [playback](../apps/starchess/timeline/cue-playback.puml) separately.

**Proposed F* lemma.** For a mobile Tank that survives C and occupies a captured Tank's square,
its mode immediately after C is mobile regardless of the victim's mode. At the F siege step,
toggle that survivor's own mode exactly once if its order executes. A dead actor contributes
no toggle. Project siege to squares only for living Tanks. Preserve unrelated siege on d4.

Reflect ranks and exchange colors (h6 → h1, d5 stays sieged). Interleave the two queues in
every way that preserves each side's order. Each orientation has 15 interleavings with the
toggle and 10 without it for each starting mode of the victim. At `62a838695`, all 50 cases
with a sieged victim gave the wrong final mode. All 50 mobile-victim controls agreed.
The [TypeScript regression](../../packages/starchess-core/src/__tests__/tank/siegeOwnership.test.ts)
now passes all 100 combinations against both the product and journaled native resolvers.
The general identity lemma still requires F* verification.

**Negative control.** Reject a model that retains siege whenever a Tank still occupies
the victim's square. The first divergence occurs before F, even when Blue omits its toggle.
Pair this case with [deployment over a Tank](../../packages/starchess-core/src/__tests__/gas/deployLast.test.ts)
and the [g7 collision](../../packages/starchess-core/src/__tests__/collision/collisionRaces.test.ts)
to check replacement and cancellation independently.

## Verification boundary

The [current engine](../engine-consolidation.puml) has product and native ML entry points with distinct admission rules and shared physics. Preserve those distinctions. Compare each entry point with its own contract and compare their physical results on common admitted inputs with the same rule context.

| Proposed F* module | Inputs and outputs | Guarantee |
|---|---|---|
| `StarChess.State` | Checked squares, units, mines, resources and orders | An 8×8 board has at most one live unit per square, one location per live identity and one Command Center per side. Mines retain their own order and identities. |
| `StarChess.Planning` | Recipient view, own ordered prefix and proposed order → eligibility, gas cost and projected path | Hidden occupants and enemy orders cannot influence these player-facing results. Keep authoritative queue validation separate. |
| `StarChess.Gas` | Phase, full board, orders, actor locations and pending mine contacts → board, grouped effects and surviving continuations | Resolve movement, then effects, then fixed-square deployments. Share the phase rules between B and F. |
| `StarChess.Classical` | Post-B state and surviving plans → attacks, actual travel, mine contacts and promotions | Evaluate both plans on the same starting board. Only surviving actors can continue or promote. |
| `StarChess.Turn` | Valid state and two admitted queues → successor, outcome and causal groups | Compose opening checks, B, C and F. Stop on terminal results. Apply the [turn cap and HP rules](../../packages/starchess-core/src/outcome.ts). |

Use total functions and refinement types. Give each recursive walk a decreasing measure, such as remaining ray length or unresolved movement claims. Make malformed input a typed rejection at the adapter boundary. Initially supply C outcomes to the F model as explicit inputs. Replace that assumption with the proved classical transition when composing a turn.

Keep SCFEN parsing, saved games, clocks, animation, model inference and bank ownership outside the initial model. [GameSession](../../packages/contracts/tests/game-session.test.ts) owns mineral debits and grants. The engine must produce enough information to charge each accepted deployment exactly once. Keep private identities and mutation groups inside the [causal journal](../causal-journal.md). Derive [recipient observations](../recipient-production.md) from witnessed effects.

## Proof obligations and regression witnesses

Each row names a future F* lemma family. The linked tests already exercise examples. A proof must quantify over the stated domain and include at least one reachable example satisfying its preconditions.

| Obligation | Property to prove | Existing witness |
|---|---|---|
| Symmetry | Swap colors, replace rank `r` with `9 − r` and exchange queues. Settlement commutes with that transformation. Interleaving submissions preserves physics when each player's order stays fixed. | [Mirrored turns](../../packages/starchess-core/tests/native/gas-symmetry.test.ts) |
| Vacancy | Queue e3 → e4 before e2 → e3 in B or F. A Mecha leaving e3 in C frees it for F. A stationary ally still blocks a double advance. Recheck occupancy at execution. | [Marine departures](../../packages/starchess-core/src/__tests__/gas/gasDeparture.test.ts) |
| Attack origin | After e2 × d3 the F step is d3 → d4. Shooting a visible Command Center on d3 leaves the Marine on e2. A dead actor cannot lend its order or marker to a replacement. | [HUD and ghosts](../../apps/starchess/src/__tests__/gas/marineGasOrder.test.tsx) |
| Fog | Equal recipient views and own prefixes give equal decisions, costs and previews for the same request. Vary the hidden Command Center under a Mecha's e3 → a7 aim. Actual settlement may differ. | [Browser comparison](../../apps/e2e/tests/starchess/starchess-gas-vacancy.spec.ts) · [Recipient privacy](../../packages/contracts/tests/recipient-privacy.test.ts) |
| Reservations | Reject a player's jump and Extra Step targeting the same effective square in one phase, including when C is authored last. Check this independently of gas affordability. | [Planning](../../packages/starchess-core/tests/native/planning-intents.test.ts) |
| Contact | Opposing movers meeting on a vacant square die before mine contact. Two jumping ships collide above an occupied square. The Marine beneath them survives. | [Gas contact](../../packages/starchess-core/src/__tests__/gas/gasMoverContact.test.ts) |
| Fire | All Charon rays use one post-movement board. A ship jumping h8 → e4 dies to d5 → e4. A ship jumping away escapes. A ship deployed there later in the phase survives the volley. | [Phase priority](../../packages/starchess-core/src/__tests__/gas/gasPhasePriority.test.ts) · [Defense 6](../../apps/starchess/src/tutorial/steps/live-play/live-play-defense-6.ts) |
| Deployment | Keep the intended landing fixed. Crush a non-CC arrival. Opposing drops on one square both die and produce two paid dispositions. Preserve an untriggered mine. | [Deployments](../../packages/starchess-core/src/__tests__/gas/deployLast.test.ts) · [CC lesson](../../apps/starchess/src/tutorial/steps/specials/cc.ts) |
| Conservation | Account for every birth, death, promotion and mine consumption once. A promotion preserves identity. A replacement starts without inherited siege or spent-gas state. | [Causal events](../../packages/starchess-core/tests/native/causal-events.test.ts) · [Promotion replay](../../apps/e2e/tests/starchess/starchess-promotion.spec.ts) |

For fog, also prove that the projection from a full state exposes only authorized observations. A planner that accepts a view as input can still leak information if the view builder includes hidden facts. Test paired worlds with identical visible pieces, mine knowledge and prior observations. Check public action ordering and recipient bytes separately from private event IDs.

## Migration sequence

| Stage | Deliverable | Exit condition |
|---|---|---|
| 1. Marine contact | A small F* state model, simultaneous contact function and independent rule predicate | Prove termination, determinism, valid output, both deaths, continuation cancellation and reflection symmetry. Compare the d6 case and its mirror through the handoff to C. Run both negative controls. |
| 2. Both gas phases | Dependency ordering, jumps, Charon, mines, siege and deployments | Prove the gas obligations. Compare B and F separately, including casualties, surviving actors, held mines and pending C orders. |
| 3. Planning and fog | Recipient projection, queue edits, gas accounting and separate product/native admission | Prove equal-view behavior and that failed edits preserve state. Exercise [append and removal](../../packages/starchess-core/tests/native/canonical-queue.test.ts) and [planning](../../packages/starchess-core/tests/native/canonical-planning.test.ts) corpora. |
| 4. Full turn | Opening checks, classical combat, fog discovery, mines, promotions and terminal outcomes | Prove preservation across phases. Compare [classical cases](../../packages/starchess-core/tests/native/canonical-classical.test.ts), [whole turns](../../packages/starchess-core/tests/native/canonical-turn.test.ts) and [journal parity](../../packages/starchess-core/tests/native/causal-parity.test.ts). |
| 5. Runtime qualification | An extracted candidate beside the existing resolver | Require zero unexplained differences, successful replay and privacy checks, and target-specific performance evidence before changing authority. |

### Proof and comparison procedure

1. Pin an [F* release](https://github.com/FStarLang/FStar/releases), its supported Z3 version and an OCaml toolchain. Record exact versions, verification options and model revision with each run. Start with the [termination](https://fstar-lang.org/tutorial/book/part1/part1_termination.html) and [lemma](https://fstar-lang.org/tutorial/book/part1/part1_lemmas.html) guides.
2. Check every project module from a clean build. Reject admitted goals, unchecked project axioms, disabled verification, solver timeouts and missing proofs. Document the trusted F* libraries, typechecker and [SMT solver](https://fstar-lang.org/tutorial/book/under_the_hood/uth_smt.html).
3. [Extract to OCaml](https://github.com/FStarLang/FStar/wiki/Executing-F*-code) for an offline command-line runner. Feed both implementations the same versioned fixture with initial state, ordered side queues, rule context and explicit banks where needed. Round-trip the adapters and test malformed inputs. Keep the extractor, compiler, adapters and runtime in the trust assessment.
4. Compare the first differing phase, including rejection codes, board, HP, gas, ordered mines, siege, spent markers, promotions, continuations and grouped effects. Match identities by starting unit or birth action. Preserve causal order, mine order and recipient sequence numbers. Compare public replay output separately.
5. Expand from named cases to generated legal histories, mirrored positions and alternate cross-player submission orders. Shrink failures while preserving legality and the first divergence. Save the seed, minimal input, expected outcome and regression. Never regenerate a baseline solely to make a mismatch disappear.

Once the model exists, run proof checking and the named examples on every change to rules, verification modules or adapters. Run the complete differential corpus before promoting a candidate. Fail the comparison if either runner crashes, skips an in-scope case or returns an unsupported result. Report unmodeled rules separately.

The current [turn corpus](../../packages/starchess-core/tests/native/fixtures/canonical-turn-resolution.json) contains 47 × 47 × 5 = **11,045** queue pairs. It has 9,318 settled cases and 1,727 rejections. The [classical corpus](../classical-resolution.md) covers 122,160 cases, including 44 documented corrections. These are regression baselines. Only F* checking can discharge the proposed model lemmas.

Run the existing TypeScript witnesses from the repository root before comparing a model revision.

```sh
pnpm --dir packages/starchess-core test
pnpm --dir packages/starchess-core test:native
bun --no-env-file --no-install test packages/contracts/tests/game-session.test.ts packages/contracts/tests/recipient-privacy.test.ts
pnpm --dir apps/starchess exec vitest run src/__tests__/gas/marineGasOrder.test.tsx src/__tests__/tutorialScript.test.ts
```

## Production decision and rollback

Continue [weights-only training and human qualification](PLAN-ml-adjutant.md#completion-gate) on pinned TypeScript rules while F* runs offline. Before changing engines, compare recipient observations, legal actions, encoded features, selected plans and settlement with the same frozen weights. If a rule change affects play, requalify the checkpoint and keep games from different rules revisions in separate trials.

Keep the offline reference available even if it never ships. F* establishes properties of its checked definitions. Differential tests provide evidence about TypeScript and extracted executables. An end-to-end claim requires a separate argument for extraction, adapters and the code that actually runs.

Evaluate native and browser execution separately. Measure cold start, p50 and p95 turn latency, memory, browser download size and arena throughput against TypeScript on the same fixtures and hardware. Set budgets before benchmarking. Require identical decisions on the shared rules corpus, compatible replay playback, and passing [browser collision tests](../../apps/e2e/tests/starchess/starchess-queue.spec.ts). Keep training and gameplay on the same rules revision.

During comparison, TypeScript alone advances the game and emits receipts. A candidate runs on an isolated copy. Pin the engine revision per match and retain the previous build for existing saves. On divergence, disable the candidate for new games, preserve the failing fixture and finish existing games with their pinned engine. Requalify the affected model and target before resuming rollout.
