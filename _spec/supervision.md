# Runtime supervision

`NativeJob` emits a boot frame before creating either worker. A closed, session-bound `chess-coach.job.v1` start frame admits the fixed native proof. The job checks its original ten-second boot deadline and supplies the original 300-second cleanup deadline to `NativeSession`. The proof covers initialization, open, pass/pass, and natural close of both independently owned processes. See [Native proof process lifetime](supervision.puml).

`ProcessTransport` owns one child and bounded input, stdout, and stderr. It checks one outstanding request per pipe, rejects unsolicited output, and distinguishes natural stream completion from forced termination. The session revokes the pair on a deadline, channel, binding, or comparison failure. See [Private staged runtime protocol](runtime-protocol.md).

The separate Rust GPU owner owns its Linux clock, helper process groups, exact container identity, and cgroup observation. Its cleanup requires both process reaps and exact cgroup pathname disappearance under stable observation identities. The owner and its Bun job expose disabled ordinary entrypoints. Synthetic lifecycle tests exercise their integration. See [GPU owner](gpu-owner.md).
