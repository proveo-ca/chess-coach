# Canonical full-turn composition

[Engine consolidation](engine-consolidation.puml) places product and native ML settlement on one physics kernel. Each facade applies its own admission checks before settlement. Optional journaling records the same result.

## Goal

Begin the turn with simultaneous Command Center checks. If play continues, resolve B, [classical combat](classical-resolution.md), then F. The [gas interaction matrix](packages/starchess-core/gas-phase-vacancy.puml) ties each decision to a tutorial or regression.

1. Resolve Extra Steps and Tactical Jumps for both sides. Two ships jumping to one square collide before landing. A Marine on the square survives. Other opposing movers that meet on a vacant square die together before mine contact.
2. Resolve Charon against one post-movement board. A ship that leaves the aim square escapes. An arriving ship can be hit. Apply mine drops and siege changes before deployment.
3. Deploy at the ordered squares. A new ship survives same-phase Charon. Two opposing drops on one square both explode. Both sides pay.

F uses the actual C movement or fog approach of the actor. Gas markers follow those moves together. An unexecuted order cannot transfer a marker. A captured or replaced unit leaves no marker for its successor.

## Tank siege ownership

Each Tank owns its mode. SCFEN `S:` lists the current squares of living sieged Tanks.
When a Tank dies, remove its siege flag even if another Tank occupies that square in the same phase.
A mobile Tank stays mobile through a capture. A Tank that fires in place keeps its mode.
Deployment and promotion into a Tank both start in mobile mode.

Bind an F siege order to the Tank that submitted it before B.
At the [C → F boundary](packages/starchess-core/submit-turn-activity.puml), locate the surviving actor at its actual landing square.
At the F siege step, apply its valid `siegeMode` order exactly once.
If that actor died, discard the order even if another Tank occupies its origin or destination.
Leave unrelated Tanks unchanged.

### Vermeer h8 regression

Replay `sc-mxzg9o63-tglb8d8`, turn **24 → 25**. Pass this queued position to `endScTurn` with `skipTurnStartChecks: true`.

```text
SCFEN|4k2r/B1Bnp3/5P2/3b4/3R1BP1/7R/2P1PPK1/8|24|11|P|G:00:33|B:7:5|Q:w:C=h3h8,F=siegeMode:h3,F=deploy:g2:h2:p,F=stimStep:f2:f3;b:B=deploy:e8:f7:r,C=d7e5|U:d4e8g2h3|S:d4h8|M:w:;b:g5
```

**Corrected playback.** Red's sieged Tank dies on h8. Blue's mobile Tank moves from h3 to h8.
Only the F order changes Blue's Tank to siege mode. The [timeline](apps/starchess/timeline/cue-playback.puml) shows that single transition.
Blue's d4 Tank remains sieged throughout.
Review preserves the recorded final position of older games.

**Historical defect.** After C, [`endScTurn`](../packages/starchess-core/src/resolve/submit-turn.ts) retained a siege flag whenever any Tank occupied the square.
Blue inherited Red's flag on h8. The single F toggle then switched Blue to mobile.
`siegedThisTurn = ["h8"]` records the toggle location. Check `next.siegedTanks` separately for the resulting mode.

Vary only Red's initial h8 flag and Blue's `F=siegeMode:h3` order. Keep both deployments and the Marine's F step.

| Red h8 before C | Blue F toggle | Required after C | Required after F | Observed after F at `62a838695` |
|---|---|---|---|---|
| Sieged | Yes | `S:d4` | `S:d4h8` | `S:d4` |
| Sieged | No | `S:d4` | `S:d4` | `S:d4h8` |
| Mobile | Yes | `S:d4` | `S:d4h8` | `S:d4h8` |
| Mobile | No | `S:d4` | `S:d4` | `S:d4` |

For the recorded orders, both the observed and corrected positions give Blue the lethal h8 → e8 shot at the next turn opening.
Checking the winner alone misses the defect.

The [ownership tests](../packages/starchess-core/src/__tests__/tank/siegeOwnership.test.ts) compare the product and journaled native resolvers across all 100 orderings and controls.
The [browser regression](../apps/e2e/tests/vfx/vfx-combat-feedback.spec.ts) plays a fresh resolution of the recorded orders in Review.
The [fog regression](../packages/contracts/tests/recipient-privacy.test.ts) varies a hidden victim's mode on a6.
Blue receives identical observations in both cases. Only Blue's own F toggle reveals the Marine on d6.

## Boundaries

The canonical kernel owns physical settlement and its timeline consequences.
It does not issue a session or a model planning permission.
Timeline event IDs and final snapshots do not authenticate a recipient loss witness.
The approved consolidation retains actual-mutation causal journaling at the canonical kernel, with host-only collection and no final-snapshot witness inference.

Keep actor identities local to settlement when checking Marine double eligibility and F siege ownership.
Pass the rules-derived result directly to the internal classical composer.
Do not migrate the old WeakMap consume protocol or its companion wire.
The public classical entrypoint still grants no native-double override.

Turn-open chips grant no mineral income.
The separate mineral owner must retain explicit banks across every kernel result and apply actual settlement grants/debits/receipts.
Do not infer historical payments or restore missing bank fields with a turn-based estimate.
Canonical core result fields alone are not the complete game/learning state.

## Verification

The native turn corpus has 47 queues per side and five board variants. Swapping colors and reflecting the ranks compares 11,045 queue pairs. Both orientations agree on 9,318 settled and 1,727 rejected cases. The tests compare placement, HP, mines, siege, gas, phase, turn and special-use markers on settled boards. Separate fixtures exercise collisions above occupied squares, opposing drops and mirrored departure chains.

Compared with `e50793386`, the siege correction changes only `next.siegedTanks` in 84 cases, 42 per color.
In 78 cases the attacker stays mobile. In six the attacker enters siege on its own F order.
The five variants account for 4, 4, 4, 72 and 0 changes respectively.

Historical fixture digests came from `b4b241481fb12de4a7344e6dba8eda775af57675`. The updated fixtures keep them under `reference`. Comparison against `516e989dc` found 36 placement changes, 14 additional mine-state changes and 405 additional changes limited to gas markers. No admission counts changed in that corpus. The Naive versus Strategic arena fixture with seed 129 and reversed sides changes only on ply 7. The Marine that captures on d4 no longer inherits the Hoverbike's spent-gas marker. All 32 recorded queues and board positions match.

These checks cover the listed scenarios. They do not prove all possible game states.

[Causal journal](causal-journal.md) · [Recipient production](recipient-production.md)
