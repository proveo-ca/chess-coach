# StarChess — Extend static analysis with Quint model checking

**Proposed first PR** — Check live turn submission under competing callbacks. Can the clock choose a BattleShip while a player is picking a Tank? Can two End requests resolve one turn twice?

Quint checks a hand-written model within a step bound. It does not analyze TypeScript directly. Pair each invariant with a test that replays the same actions against the real store.

## Existing coverage

[The tutorial model](../apps/starchess/models/tutorialLesson.qnt) checks lesson changes, opponent selection, timer ownership and stale auto-end callbacks. [The runner](../../apps/starchess/scripts/check-model.mjs) verifies the fixed model for 10 steps and three deliberately broken variants for 6 steps each. Root `pnpm run test:model` already runs in `ci:test`. Reuse that path.

## 1. Live turn submission

[MatchStoreContext.tsx](../../apps/starchess/src/app/MatchStoreContext.tsx) guards timeout submission while the promotion picker is open. [matchReducer.ts](../../apps/starchess/src/app/matchReducer.ts) defaults a pending promotion to BattleShip on direct submission. Model the store entry points so a missing guard is observable.

- Model two turns, one reload and a small set of outstanding callbacks. Track turn identity, phase, opening checks, pending promotion, timer ownership and settlement count. Abstract the board to check outcomes and terminal status.
- In live play, interleave idle arming, opening checks, manual End, timeout, promotion choice and timeline completion. Exercise a timeout followed by an explicit Tank choice.
- Require opening checks to finish before normal resolution. A timeout with the picker open must preserve the choice and never submit. A turn accepts at most one normal submission and grants income only once on turn advance. A check-only animation is distinct from normal settlement.
- In tutorial mode only, queue auto-End through [BaseScreen](../../apps/starchess/src/app/BaseScreen.tsx), then press End before its deferred task runs. Respect timer ordering and cancellation. The task must neither duplicate resolution nor submit the next turn. Model `loadLesson` cancelling effects before `LOAD_SCFEN`. Treat a callback delayed past settlement as a scheduler stress test unless demonstrated in the browser.

## Ranked follow-ups

| Priority | Source and risk | Property to check |
| --- | --- | --- |
| 2 | [Review playback](../../apps/starchess/src/presentation/hud/playReviewTurn.ts) and [commit batching](../../apps/starchess/src/presentation/timeline/timelineCommitGate.ts) interact when Back interrupts a check, intent hold or pending flush. | Once cancelled, old playback cannot write a patch or advance the review cursor. Active playback flushes its last patch before completion. Review preserves the terminal live snapshot and outcome. |
| 3 | [CCDeploy](../../apps/starchess/src/presentation/specials/arms/CCDeploy.ts) and [board input](../../apps/starchess/src/presentation/board/hooks/useBoardInput.ts) spend before queueing. The reducer handles removal separately. | Rejection restores the opening balance for that attempt. Removing a paid deploy refunds it once. Removing a seeded deploy never creates minerals. Explore remove, retry and submit through both input paths. |

[engine-core](../../packages/engine-core/src/index.ts) exports FEN and move validation plus prompt formatting. Prefer property tests for those pure functions. StarChess turn rules live in `packages/starchess-core`. Keep engine internals outside the first model.

## Acceptance criteria

- Add `liveTurn.qnt` beside the tutorial model. Map each action to its store or reducer handler. Demonstrate reachable ordinary settlement, terminal checks and promotion choice within the documented bound.
- Parameterize the runner by file, module, invariant, bound and expected result. Preserve all four tutorial checks. Verify the fixed model and require counterexamples for bypassing the picker guard and allowing a stale submit. A parse error, timeout or verifier failure must fail CI even for a broken variant. Report the failing module and retain the trace.
- Replay each counterexample’s input sequence with a controlled scheduler in [the match store tests](../../apps/starchess/src/__tests__/matchStore/). Compare phase, chosen unit, turn number, settlement count and balance after each relevant action. If a real defect reproduces, capture it in a regression test before changing behavior.
- Run `pnpm run test:model` and `pnpm --filter @chess-coach/starchess test -- src/__tests__/matchStore src/__tests__/matchReducer`. Record bounds and runtime in the PR.
