# StarChess native rules

The product and native ML paths share the StarChess rules in `packages/starchess-core`.
The native engine barrel exposes board and move helpers, planning, and settlement.
[Shared engine](engine-consolidation.puml)

## Retained semantics

- White Marines attack diagonally toward increasing ranks; black Marines attack toward decreasing ranks.
- Sliding attacks stop at intervening occupancy; leap attacks ignore it.
- Command Centers can attack each other from adjacent squares.
- CC checks use the attacking side's visibility callback, not per-attacker vision.
- CC checks sort white before black, then by origin square.
- Income tiers are 1 through turn 10, 2 through turn 20, and 3 thereafter.
- Gas refills each turn; it does not accumulate.
- Planning clocks are 10,000 / 15,000 / 22,000 ms by income tier.
- Stored material caps at 12; opening banks hold 3; deployed material uses canonical piece costs.
- Snapshot gas already includes queued spends; overlay accounting skips matching queued sequence numbers.
- Both CCs dead yields a draw; one dead yields the other side's win; at turn 45, remaining CC lives decide.
- A Marine's classical double is positional: white ranks 1–2, black ranks 7–8. Intermediate and destination occupancy block it.
- Empty Marine diagonals require a hostile mine target; promotion defaults to BattleShip (`q`).
- Sieged Tanks fire along the whole cross without relocating; intent generation leaves interception to resolution.
- CC-target classical intents carry `dropsAtResolve`; move generation does not implement resolution.
- Mine path contact excludes Hoverbikes and Command Centers. The actual canonical mine cap is 3 per side, despite stale comments in the reference types describing 2.
- Fog unions friendly-unit geometry and own mine tiles. Mecha pings reveal BattleShip pieces without lighting their tiles. Cumulative light removes redundant pings.
- Recipient move planning must not read unseen opponent occupancy. Shape-only intents may cross unseen blockers; resolution discovers them later.

## Verification

Run the native engine fixtures under `packages/starchess-core/tests/native`.
The suite covers geometry, fog, mines, economic limits, classical actions, and simultaneous settlement.
[Turn planning](turn-planning.md) · [Turn resolution](turn-resolution.md) · [Causal journal](causal-journal.md)
