# Recipient-local queue eligibility

## Scope

The planning rules in `packages/starchess-core/src/engine` serve the game, the native engine and the recipient planner. The [gas interaction matrix](packages/starchess-core/gas-phase-vacancy.puml) defines move priority and contact outcomes.

Use `bun test packages/starchess-core/tests/native` to check the planning corpus and turn rules.

`knownAppendFailure` applies known-board actor, shape, timing, mine-cap and vacancy constraints. It accepts player knowledge, not a simulator snapshot. A caller must provide currently known pieces, not unseen occupancy or stale sightings as current blockers. Hidden paths remain resolution concerns. This recipient helper does not enforce gas/mineral affordability, charge resources, enforce the complete queue contract or resolve actions.

A player can reserve an Extra Step into a square that an ally will leave by that phase. The player queues the front Marine first. The planner uses only that player's orders. The resolver checks actual occupancy again after collisions, attacks and blocked moves.

| Plan | Result |
|---|---|
| e3 → e4 and e2 → e3 in B or F | The front Marine vacates e3 before the follower moves. |
| Mecha e3 → d4 in C | The Marine on e2 can enter e3 in F. B comes too early. |
| Marine e2 × d3 in C | The F step starts at d3 and targets d4. A unit on e3 cannot block that path. |
| Marine e2 → e4 through a stationary ally on e3 | A double advance cannot clear e3. The planner rejects the extra step. |
| An ally fires from e3 without moving | The ally still blocks e3. |
| Marine e2 fires at a visible Command Center on d3 | The Marine stays on e2. Its F step targets e3. |
| Mecha e3 aims at a7 in fog | Offer F e2 → e3 whether a7 hides a Command Center or is empty. Resolve the step only if e3 clears. |
| A jump and an Extra Step by one player target the same square in the same phase | Reject the plan. Check the effective F landing even when C comes last. |

SCFEN records the original Marine and the one-step target from its starting square. For a capture from e2 to d3, the queue keeps `F=stimStep:e2:e3`. The display shows d3 → d4. The resolver starts the F step where the Marine actually finished C. A later block stops the step.

`orderBHeadsFirst` and settlement share `orderGasPhase`. It resolves movement dependencies before effects and deployments. A new Tank starts in mobile mode even if it replaces a sieged Tank.

`nativeClassicalChecks` separates the insertion-time actor/siege context from the resulting queue context. Later births, replacements, transfers, held/immediate promotion and siege toggles can change the resulting actor. The fold uses local transfer tags to distinguish pieces that occupied the same square. These tags are temporary rule-evaluation data, not paid lineage IDs, authorization tokens or a persistence framework.

Preserve lawful native drops, reject invented Marine doubles, and retain insertion diagnostics even when later actions change the resulting state. Ignore opponent actions when evaluating an own classical dependency. Do not query visibility, hidden mines, opponent queues or speculative resolution.

Deployments use the living CC in B and its projected classical landing in F. Command Centers cannot be crushed. Charon accepts empty diagonal targets. The player can therefore intercept a ship that jumps onto that diagonal.

## Authoritative edits

`queue-validation.ts` and `queue-action.ts` separately adapt the canonical trusted-snapshot command path. They are not actor-safe planning APIs. They may read full occupancy and mine state. Never call them from recipient feature extraction or use their hidden-dependent errors as policy observations. A future host bridge must distinguish recipient admission from authoritative resolution and receipt production.

`addScAction` requires planning phase, checks canonical CC/action admission, enforces one C per side and one special per original actor square, assigns monotonically increasing sequence numbers, validates both insertion/result dependencies, and debits special gas only after validation succeeds. `removeScAction` validates remaining dependencies before returning an edit, refunds special gas up to current income, preserves remaining sequence numbers, and clears the removed origin's special-used marker. Failed edits leave the source snapshot unchanged.

The queue accounts for gas. GameSession charges deployments from the journal. See [causal-journal.md](causal-journal.md).

## Verification goals

The [planning corpus](../packages/starchess-core/tests/native/planning-corpus.ts) checks 49,152 dependency results and 344,064 append decisions across 1,536 worlds. Compared with the branch baseline, 10,768 dependency results change for queues containing a deployment, a Marine step and a classical move. The front unit moves before its replacement lands. The append fingerprint stays unchanged. Separate tests exercise the new departures and the shared landing prohibition.

The [queue corpus](../packages/starchess-core/tests/native/queue-corpus.ts) independently fingerprints 92,518 append attempts and 6,502 removals. The fixtures keep the historical commit and digests separate from the current expected results.

The integration test starts with validated recipient observations and candidates. It exercises append checks, authoritative queue edits and the feature encoder. [Turn resolution](turn-resolution.md) covers actual contacts.
