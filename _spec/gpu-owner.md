# GPU owner and one-attempt job

`crates/gpu-owner` owns the Linux manager, process, cgroup, telemetry, and cleanup boundary for the separate GPU job. `run_once` and `run_once_with` expose the source path exercised by synthetic tests. The Rust CLI provides help and rejects ordinary launches with `SOURCE_ONLY_DISABLED`. The Bun GPU job exposes `runGpuJobLoop` and its ordinary entrypoint also reports `SOURCE_ONLY_DISABLED`. See [GPU owner and one-attempt job](gpu-owner.puml).

## Input and host observation

- The closed owner manifest binds exact original bytes to an independent SHA-256. It supplies manager, image, device, limits, observation and state paths, registered helper inputs, and an exclusive evidence destination.
- The owner pins executable files through descriptor-relative opens and checks the actual length and digest. It executes through the retained descriptor. It retains state/config and observation identities for later checks. These guards assume the selected manager, helpers, and kernel.
- Outside-control observations bind to the registered aggregate envelope. The native job uses four CPUs, 8 GiB RAM, zero extra swap, 512 PIDs, and a 2 GiB tmpfs inside that memory bound. The aggregate cap is 12 CPU threads and 24,000,000,000 bytes. The job only receives the registered private state bind.
- The legacy NVIDIA device-request profile selects one UUID and compute capability. Required runtime and injection expectations accompany the input. See [Native policy runtime images](gpu-build.puml).
- The owner checks manager labels, token, selected image, and the cgroup leaf's controls and membership before it releases the start frame. It retains stable ancestry for later observation.

## Clock and lease

Capture `CLOCK_BOOTTIME` before validating or preparing the input. The absolute timer wins over simultaneous process I/O. The owner requires startup strictly before 10 seconds, ends normal work at 297 seconds, and requires complete cleanup before 300 seconds from the same origin.

The registered telemetry helper publishes one bounded UUID-filtered sample. The owner checks its driver and memory fields, natural EOF, zero exit, and reap. Observation time is the query start. One query can be outstanding, and an expired lease stops owned work before a later sample can replace it. See [Cooperative GPU lease](gpu-cooperative-policy.md).

## Job protocol

The closed `chess-coach.gpu-job.v1` wire has one start frame and three possible reply kinds.

| Message | Binding |
| --- | --- |
| `boot` | Session only |
| `run-attempt` | Session, attempt, exact input bytes and digest, owner elapsed time |
| `startup` | Session, attempt, input digest, initial model identity, derived descriptor digest |
| `attempt-proposal` | Session, attempt, input and descriptor digests, exact proposal and its digest |

The job waits for actual EOF after the single LF-terminated start frame before reading the embedded input or touching model and state paths. The owner accepts startup only after full write and stdin closure. The job uses elapsed owner time plus elapsed local boot time.

The attempt binds the initial record, model config, initial state, and exact derived descriptor. It runs master 101 at ordinal 0 once. Startup follows owned learner admission. The job closes the coordinator before emitting its proposal. The owner requires natural output completion and zero exit. See [Native checkpoint transactions](checkpoint-runtime.md).

Both sides check the closed proposal shape, first-attempt bindings, and the exact raw descriptor token from the same proposal bytes. Duplicate decoded JSON keys fail admission. Rust integer parsing normalizes numeric `-0` to semantic zero while preserving exact bytes for hashing. The Rust and Bun decoders retain their respective lexical integer semantics.

## Failure and cleanup

Storage, timing, protocol, and custody failures latch the first failure. Cleanup drains and reaps owned helpers without advancing queued stdin. It authenticates labels, token, and selected image before removing the exact owned container ID. It stops owned helper groups before reaping their leaders.

Cgroup absence requires final-component `ENOENT` under the stable observation chain and link count zero on the held leaf. A renamed or empty cgroup fails that check. Evidence faults stop ordinary work and allow cleanup to continue with bounded reporting.

The synthetic lifecycle fixtures exercise the owner with fake manager, telemetry, and learner processes, the real Bun job loop, and SQLite. A successful synthetic report carries `training_ready:false`.
