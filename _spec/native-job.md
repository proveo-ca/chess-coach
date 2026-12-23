# Native job envelope

The shared job owns both seats, feature encoding, native scoring, and learning.
Use standard operating-system resource limits and monotonic deadlines.
The GPU owner checks runtime configuration and effective cgroup limits before admitting work.
It tracks the owned process and container through completion or bounded cleanup.

The envelope limits CPU, memory, swap, tasks, and temporary storage.
The supervisor keeps the original deadline through failure and reserves time for cleanup.
Run target-specific checks for effective limits, child inheritance, and cleanup.
[GPU owner](gpu-owner.md) · [Supervision](supervision.puml)
