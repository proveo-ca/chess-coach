# Canonical full-turn composition

Current ownership: [engine-consolidation.puml](engine-consolidation.puml) places both product and native ML settlement on one `starchess-core` physics kernel. Their validation contracts remain distinct, and optional journaling does not choose validation. **Move tests; retire shim** places the retained turn tests, corpus helper and fixture under `packages/starchess-core/tests/native` and retires the forwarding workspace without changing canonical core source. Current command: `bun test packages/starchess-core/tests/native`. Fresh layout verification is pending; [architecture.md](architecture.md#current-consolidation-verification--scoped-bun-pass) retains the historical consolidation pass. Native/runtime/training qualifications remain separate. The reference results and paths below describe historical source; fixture bytes/modes and raw historical source fields remain unchanged.

## Goal

Migrate canonical `beginScTurn` / `endScTurn` physics from `packages/starchess-core/src/resolve/submit-turn.ts` at `b4b241481fb12de4a7344e6dba8eda775af57675`.
Compose the current queue/dependency/mine/Charon primitives and [classical settlement](classical-resolution.md).
Preserve heads-first B order, held Marine mine walks, positional rewrite/identity checks, promotions, F same-actor anchors, fire-and-forget Charon, siege and jump contacts.

## Boundaries

The canonical kernel owns physical settlement and its timeline consequences.
It does not issue a session or a model planning permission.
Timeline event IDs and final snapshots do not authenticate a recipient loss witness.
The approved consolidation retains actual-mutation causal journaling at the canonical kernel, with host-only collection and no final-snapshot witness inference.

Keep ephemeral native actor/transfer identity only for rule-level positional double eligibility.
Pass the rules-derived result directly to the internal classical composer.
Do not migrate the old WeakMap consume protocol or its companion wire.
The public classical entrypoint still grants no native-double override.

Turn-open chips grant no mineral income.
The separate mineral owner must retain explicit banks across every kernel result and apply actual settlement grants/debits/receipts.
Do not infer historical payments or restore missing bank fields with a turn-based estimate.
Canonical core result fields alone are not the complete game/learning state.

## Verification

Compare full resolver results with the pinned corpus in `packages/starchess-core/tests/native`.
Check B/C/F ordering, native queue admission, delayed swaps, terminal chips, and causal parity.
[Causal journal](causal-journal.md) · [Recipient production](recipient-production.md)
