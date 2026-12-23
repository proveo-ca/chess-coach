# Canonical classical settlement

[Engine consolidation](engine-consolidation.puml) keeps the product and native validation paths on the same physical resolver in `packages/starchess-core/src/resolve/resolve-turn.ts`. [Game core](game-core.md) specifies the live own-Marine promotion guard and delayed-swap `phase3.mines` synchronization.

Run `bun test packages/starchess-core/tests/native` for the current cases. [Architecture](architecture.md#current-consolidation-verification--scoped-bun-pass) records the historical consolidation pass. The native runtime and training checks run separately.

## Goal

Migrate the canonical classical phase from `packages/starchess-core/src/resolve/resolve-turn.ts` at `b4b241481fb12de4a7344e6dba8eda775af57675`.
Preserve game behavior without migrating the old provenance companion wire or authorization machinery.
This phase consumes the already verified mine/contact/travel/ray primitives.

## Retained order

Apply these first-matching plan rules in order: jump immunity, blocked Marine forward step, enemy CC destination, own occupied destination, empty Marine diagonal, upstream ray contact, occupied target, mined empty target, sliding fog contact, sieged empty shelling, quiet fallback.
Evaluate both plans against the same starting board.
Apply direct casualties as one attack wave before relocation.
Resolve occupant/quiet movers with actual travel contact and mine landing timing.
Apply deferred path-reveal captures and CC shots against live operands.
Resolve delayed departures/swaps, spent mines and final live promotions in canonical order.

Keep CCs out of ordinary unit destruction.
Moving CC contacts preserve canonical stop/capture behavior.
Spend all mines on a consumed tile while preserving first-matching mine selection.
Preserve B/C/F Marine walk annotations and positional native-double permission from the trusted turn composer.
Public `resolveTurn` has no caller-supplied native-double permission.
The internal composer entrypoint takes rules-derived context, not a serialized authorization flag.

## Verification

The previous resolver reproduced the pinned digest across all 122,160 canonical cases.
An exhaustive comparison found 122,116 unchanged results and 44 corrections.

| Starting squares | Changed results |
| --- | ---: |
| `c3/f6` | 2 |
| `d4/e4` | 42 |

In eight cases a Marine leaves its origin and dies on a mine. The following unit stays on the vacated square.
In 36 cases path truncation turns opposing ground sliders’ moves into a head-on swap. Both units collide before either can trigger a mine.

[`canonical-classical.test.ts`](../packages/starchess-core/tests/native/canonical-classical.test.ts) identifies the 44 cases by placement, targets and mine layout.
It checks each full corrected result against explicit expectations and independently reconstructs its historical result for the original digest.
The other 122,116 cases contribute their actual results to that digest. The pinned JSON remains immutable.

Compare full resolver results with the pinned corpus in `packages/starchess-core/tests/native`.
Check occupied paths, simultaneous arrivals, pending CC shots, mines, siege, and promotion.
[Causal journal](causal-journal.md) · [Recipient production](recipient-production.md)
