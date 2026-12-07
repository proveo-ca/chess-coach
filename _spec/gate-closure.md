# Native reference verification

The native proof checks the current engine against APIs built from a pinned reference revision. `tooling/reference-entrypoints.json` names the fixed revision, Bun version, and six entrypoints. The reference suite authenticates the original Git commit and tree bytes, compares the index and physical inputs, and checks the bundle inventory. See [Reference graph authentication](reference/object-graph-authentication.puml).

`build-reference.ts` writes the selected Bun bundles to an exclusive output tree. It bounds input, output, and metadata, scopes files to the supplied source, and rejects external imports outside built-ins. The Docker recipe copies those bundles and the three native policy binaries to fixed paths. See [Native policy runtime images](gpu-build.puml).

The runtime file verification API checks an externally supplied manifest digest, required paths, strict ordering, count and byte ceilings, and exact file hashes. It rejects symlink components beneath its supplied root. Bundle closure tests check that the reference worker stays independent of the current resolver and that the native proof workers exclude planning, scoring, and learning dependencies. See [Native reference verification](gate-closure.puml).

The owned proof compares staged current and reference boundaries through init, open, pass/pass, and clean close. The CUDA numerical and host execution checks have their own requirements. See [Native staged transaction](runtime-protocol.md) and [Native F64 backends](gpu-readiness.md).
