# Versioned observation/action representation

## Contract

The operator approved replacing the estimator-dependent 418 meanings and the linear scorer. The contract moved to `chess-coach.features.v1`, the belief channel landed as the parallel version `chess-coach.features.v2`, and the BC pilot's measured finding forced one more representation revision: **`chess-coach.features.v3`** — the action block is now scaled (`actionScale` 3.5, mass-equalizing the 592 action coordinates against the 2068 shared state coordinates, 2068/592 ≈ 3.49). The candidate rows of one observation differ ONLY in the action block, and at scale 1 the shared state mass swamped the row-discriminative signal: the BC probe measured fresh-window teacher agreement 0/8 at every tested learning rate. Dimensions are unchanged (2,660); only action-block values scale. v1/v2 checkpoints are incompatible either way. Do not migrate the enemy-economic estimator, calibration artifacts, ownership kernel or float-hex codec.

`schemas/feature-layout.json` defines 2,660 values per candidate:

```text
state  = 32 board planes * 64 squares + 20 scalars = 2068
action = 4 ordered slots * 148 values              = 592
total  = 2660
```

The board planes encode own units, currently observed enemies, last enemy sightings and age, lit/dark-revealed/ever-lit masks, own mines, own siege mode and confirmed own-unit paid/replacement values, plus six belief planes: the CC posterior mass per square (`belief.ccDist`), its current focus square (`belief.ccFocus`), runner-ghost density (summed confidence of every remembered runner that could stand there, clipped to 1; `belief.runnerGhost`), attacker presence, age (`attackerAgeScale` 3) and paid value. Scalars encode normalized own resources, witnessed economic totals and the known-vs-seen account (`kvsKnown/128`, `kvsScouted/576`, `kvsCaptured/576` — counts only witnessed enemy deaths, a lower bound — `kvsGap/576` — signed, a scouted surplus is negative) plus the CC cue mass (`ccStrength/16384`). The belief planes carry the recipient's own fog-legal memory, never the true hidden bank, and no channel queries simulator state.

For black, flip ranks while preserving files. Both sides advance toward increasing relative rank. Flatten planes in channel-major, then file-major square order. Each ordered action slot carries presence, kind, timing, origin, optional destination, optional spawn choice and optional promotion choice. An absent slot has presence 0 and zero categorical values. That is a defined inactive-action mask, not padding missing features.

Candidate validation checks syntax, side and bounded action cardinality. It is not full game legality. The separately versioned bounded enumerator now applies recipient-local append, resource and own-dependency checks. It does not query hidden simulator blockers. `encodeFeatures` returns a fresh caller-owned Float64Array and leaves input JSON unchanged.

## Action space (v3 scaling)

Every action-block coordinate is written at `actionScale` 3.5 instead of 1. The rationale is measured, not stylistic: all 513 candidate rows of one observation share the 2,068 state coordinates and differ only in the 592 action coordinates, so at scale 1 the row-discriminative signal was ~29% of the feature mass and the shared-state gradient components dominated training dynamics (the BC pilot's probe measured the teacher logit moving against its own objective on memorized windows). Mass equalization puts the action block on par with the state block so per-row differences survive the shared output-weight competition. The kvsGap scalar stays signed; action values are bounded by ±`actionScale` in the inference contract's ±1e6 envelope.

## Action space (v2 injection)

Enumeration stays `chess-coach.enumeration.v1` (512 rows). The inference wire moved to `chess-coach.inference.v2` accepting 1..513 rows: for injected ML seats the runner hoists one shadow-strategic probe per window and offers its committed, parent-validated plan as a single extra candidate row — deduplicated against the enumerated plan keys, so an already-covered plan adds nothing. The decision journal is `chess-coach.decision.v2` (`injectedCount`, `selectedIndex` may reach the injected row). Frozen `ladder-game.v1` records keep decoding: the new record fields (`provenance.actionSet`, decision `injectedCount`) are optional. Committed-plan coverage is total under injection by construction; the coverage receipt reports the enumerated-only shortfall it closes.

Injected games are **not fog-honest evaluations of the seat**: the injected row is the omniscient strategic teacher's committed choice (true placement plus true opponent bank through the probe context — the baseline's own by-design omniscience). One omniscient hint per window is inherent to the mechanism. Strength or agreement figures for an injected script id therefore measure "seat plus that hint" and must never be read as the seat's own fogged ability; the receipt separation (dedicated script id, per-record `actionSet`, per-decision `injectedCount`) exists so the two configurations can never be confused.

## Model

The operator selected standard Burn Linear(2660,32) -> ReLU -> Linear(32,1), with a seeded default hidden initializer and zero, bias-free output head. Initial candidate logits are all zero, while hidden parameters remain nonzero. Callers seed the configured device before initialization; constructors do not reset a shared RNG. F64, summed episodic REINFORCE, frozen baseline, SGD and native records remain.

A plain linear scorer of `[state, action]` would lose the shared state term under candidate softmax. The nonlinear model can reverse candidate preferences with state. Tests use an explicit XOR-shaped parameter fixture to verify this capacity, and a seeded synthetic optimizer test verifies reproducibility and hidden-layer learning after the initial output-head step. These tests do not prove game improvement or host-budget admission.

Standard JSON model configuration binds feature version, input dimension, hidden width, architecture and exact native-record SHA-256. Requests carry the same feature version. Burn validates native tensor compatibility before scoring. Neither metadata nor a checkpoint hash authenticates the producer or authorizes training.

## Community interfaces

- OpenSpiel player observations/information state: https://openspiel.readthedocs.io/en/latest/concepts.html
- PettingZoo observations/action masks: https://pettingzoo.farama.org/tutorials/custom_environment/3-action-masking/
- Burn supported modules: https://burn.dev/books/burn/building-blocks/module.html

These guide interface design; neither OpenSpiel nor PettingZoo is added as a dependency or claimed to implement StarChess.
