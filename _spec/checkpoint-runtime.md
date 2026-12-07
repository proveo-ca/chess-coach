# Native checkpoint transactions

`TrainingCampaign` runs masters 101–105 serially with independent initial Burn records and RNG streams. The curriculum alternates corpus and live episodes and alternates the live seat. `TrainingStore` consumes the schedule and RNG state when it commits `STARTED`. The persisted descriptor binds the selected model and frozen baseline before the coordinator creates match or learner processes. See [Native checkpoint transactions](checkpoint-runtime.puml).

`MatchSession` proves completion through the owned game, sample, and redundant learner channels. The coordinator publishes the bounded journal/history and any agreed native model proposal before one SQLite transaction commits their references with the updated attempt, streams, model, counters, and baseline. Attempt IDs and master ordinals are unique.

- Eligible completion inserts the return after the frozen-baseline update. The state counts nonzero policy-gradient updates separately from L2-only updates.
- Verified zero-choice completion advances the verified count and the observed state prefixes. It leaves the model, baseline, and pending checkpoint unchanged.
- Checkpoint cadence is 100 completed attempts. A due checkpoint waits for an eligible completion and records the actual epoch in that transaction.
- The store uses an exclusive private database, foreign keys, FULL synchronous transactions, DELETE journaling, and bounded pages. Ambiguous durability, infrastructure failure, and integrity failure stop the campaign. Read-only inspection supports diagnosis.

Each master requires 1000 started and verified completions and at least one nonzero policy-gradient update. Finalization publishes five checked artifacts and selects master 101. Scoring receives the authorized model config and record through the inference interface. The store retains private scheduling state and history.

The capacity model reserves SQLite and its journal inside the bounded private state store. Target filesystem fit and operational durability require separate evidence. See [State persistence](state-persistence.md) and [Match runtime](match-runtime.md).
