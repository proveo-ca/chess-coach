# Provisioned pinned reference worktree (`b4b24148…`)

Purpose: make `packages/runtime/tests/reference-bundles.test.ts` runnable under a
bare `pnpm ml:test` in this VM while keeping every existing guard intact
(explicit absolute root, canonical root, exact pin HEAD, index == commit tree,
no symlinks among tracked files, fail-closed input audit).

## Layout (reproducible)

```
git worktree add --detach .git/reference-worktrees/b4b24148 b4b241481fb12de4a7344e6dba8eda775af57675
```

- Worktree location: `.git/reference-worktrees/b4b24148` — inside `.git`, so it
  never pollutes `git status`; registered as a normal linked worktree.
- Workspace links (root-level, realpath stays INSIDE the worktree so bundle
  inputs are recorded as the pinned source paths):
  - `node_modules/@chess-coach/starchess-core -> ../../packages/starchess-core`
  - `node_modules/@chess-coach/starchess-arena -> ../../packages/starchess-arena`
- External dependencies as REAL FILES at the ROOT level (exactly the retained
  `reference-prep-2/selected-reference.json` layout; per-package copies are
  deliberately absent so Bun resolves the root-level ones):
  - `node_modules/fflate/package.json` + `esm/index.mjs`
    (from `artifacts/training-functional/reference-inputs/fflate-*`)
  - `node_modules/jssha/package.json` + `dist/sha256.mjs`
    (from `artifacts/training-functional/reference-inputs/jssha-*`)

## Verification (2026-12-02)

- `buildReferenceBundles` output is byte-identical to the retained receipt:
  **483 inputs vs 483 retained, zero deltas**
  (`artifacts/ladder/debug-reference-inputs.ts`).
- `reference-bundles.test.ts`: **26/26 pass**
  (`CHESS_COACH_REFERENCE_ROOT=<worktree> bun test …`).
- The audit still fails closed: inputs must match either the pinned git tree
  or the two digest-pinned dependencies recorded in
  `packages/runtime/tests/fixtures/reference-sources.json`
  (`node_modules/fflate/esm/index.mjs` 91,765 B,
  `node_modules/jssha/dist/sha256.mjs` 10,033 B) — anything else, or any byte
  drift, still throws `BUNDLE_INPUT_NOT_PINNED`.

## Default wiring

`package.json` → `ml:test` defaults
`CHESS_COACH_REFERENCE_ROOT` to this worktree when the variable is unset;
an explicit environment value always wins, so host operators keep their own
retained reference root.

Reason the audit needed the digest-pinned allowlist: the six pinned entries
statically import fflate (via the core) and jssha/sha256 (via the arena
reducer chain), so their bundle inputs cannot be git-tracked at the pin —
the retained build's own receipt records exactly these two dependency
inputs. The allowlist pins those bytes; it does not trust node_modules.
