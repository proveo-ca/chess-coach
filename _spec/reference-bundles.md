# Pinned reference bundles

The runtime consumes six fixed Bun bundles from an independently pinned StarChess revision.
The source list and Bun version live in `tooling/reference-entrypoints.json`.
Build from the pinned source tree with its independently verified dependency bytes.
Keep reference packages and compiled outputs outside the current product implementation.
[Object graph authentication](reference/object-graph-authentication.puml)

The reference verification authenticates the commit and tree objects before reading their entries.
It checks physical files and the index against that graph, then checks each consumed bundle input
against its expected path, size, and digest. Missing objects fail locally. Validation directs Git
to skip replacement objects, lazy fetch, and user filters.

The CPU and CUDA images install the bundles at fixed `/app/reference/` paths.
The corpus manifest and source stay separate from the generated bundle outputs.
A verifier exercises reference initialization, planning, settlement, and corpus fingerprints.
[Build contract](gpu-build.puml) · [ML setup](../ML_SETUP.md)
