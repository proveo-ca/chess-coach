# Canonical full-turn composition

[Engine consolidation](engine-consolidation.puml) places product and native ML settlement on one physics kernel. Each facade applies its own admission checks before settlement. Optional journaling records the same result.

## Goal

Begin the turn with simultaneous Command Center checks. If play continues, resolve B, [classical combat](classical-resolution.md), then F. The [gas interaction matrix](packages/starchess-core/gas-phase-vacancy.puml) ties each decision to a tutorial or regression.

1. Resolve Extra Steps and Tactical Jumps for both sides. Two ships jumping to one square collide before landing. A Marine on the square survives. Other opposing movers that meet on a vacant square die together before mine contact.
2. Resolve Charon against one post-movement board. A ship that leaves the aim square escapes. An arriving ship can be hit. Apply mine drops and siege changes before deployment.
3. Deploy at the ordered squares. A new ship survives same-phase Charon. Two opposing drops on one square both explode. Both sides pay.

F uses the actual C movement or fog approach of the actor. Gas markers follow those moves together. An unexecuted order cannot transfer a marker. A captured or replaced unit leaves no marker for its successor.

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

The native turn corpus has 47 queues per side and five board variants. Swapping colors and reflecting the ranks compares 11,045 queue pairs. Both orientations agree on 9,318 settled and 1,727 rejected cases. The tests compare placement, HP, mines, siege, gas, phase, turn and special-use markers on settled boards. Separate fixtures exercise collisions above occupied squares, opposing drops and mirrored departure chains.

Historical fixture digests came from `b4b241481fb12de4a7344e6dba8eda775af57675`. The updated fixtures keep them under `reference`. Comparison against `516e989dc` found 36 placement changes, 14 additional mine-state changes and 405 additional changes limited to gas markers. No admission counts changed in that corpus. The Naive versus Strategic arena fixture with seed 129 and reversed sides changes only on ply 7. The Marine that captures on d4 no longer inherits the Hoverbike's spent-gas marker. All 32 recorded queues and board positions match.

These checks cover the listed scenarios. They do not prove all possible game states.

[Causal journal](causal-journal.md) · [Recipient production](recipient-production.md)