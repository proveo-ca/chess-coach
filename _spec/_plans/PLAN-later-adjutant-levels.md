# NOTE — Later Adjutant levels: exploring ways to write weights

Status: **DEFERRED** — not scheduled and not an implementation plan.

## Current priority

Work only on **Level 3: Machine Learning**. The active goal is to train, freeze, evaluate, and
ship weights for the existing ML runtime in `crates/learning`, `crates/policy-io`, and
`packages/{contracts,policy,runtime}`. Later difficulty tiers are outside that work.

## Later exploration

After Level 3 has a reproducible, strength-gated model, later levels may explore multiple ways
to produce weights: different training signals, optimization methods, self-play regimes, and
model/search combinations. These are research directions, not selected algorithms or tier
definitions.

Each later proposal must define its own training-data and seed policy, artifact version,
deterministic inference mode, fallback behavior, and held-out strength gate against the frozen
predecessor. This note makes no product, achievement, or runtime commitment for later levels.
