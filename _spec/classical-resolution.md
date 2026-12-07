# Canonical classical settlement

Current ownership: [engine-consolidation.puml](engine-consolidation.puml) retains `starchess-core/src/resolve/resolve-turn.ts` as the single physical resolver behind product and native validation facades. [game-core.md](game-core.md) specifies the approved live own-Marine promotion guard and delayed-swap `phase3.mines` synchronization. **Move tests; retire shim** places the retained classical tests, corpus helper and fixture under `packages/starchess-core/tests/native` and retires the forwarding workspace without changing canonical core source. Current command: `bun test packages/starchess-core/tests/native`. Fresh layout verification is pending; [architecture.md](architecture.md#current-consolidation-verification--scoped-bun-pass) retains the historical consolidation pass. Native/runtime/training qualifications remain separate. The reference results and paths below describe historical source; fixture bytes/modes and raw historical source fields remain unchanged.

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

Compare full resolver results with the pinned corpus in `packages/starchess-core/tests/native`.
Check occupied paths, simultaneous arrivals, pending CC shots, mines, siege, and promotion.
[Causal journal](causal-journal.md) · [Recipient production](recipient-production.md)
