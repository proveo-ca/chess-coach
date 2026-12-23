# Private staged runtime protocol

Each `chess-coach.native.v1` direction carries closed JSON with an exact session, operation, message ordinal, and cursor. The launcher selects fixed current and reference entrypoints and independently owns their pipes. See [Native staged transaction](runtime-protocol.puml).

1. The workers stage initialization, turn opening, or settlement against the committed parent.
2. `NativeSession` compares the normalized boundaries. It checks each recipient's planning ordinal and contiguous event sequence against that recipient's prefix.
3. The coordinator commits the exact staged cursor and boundary digest in both workers. It publishes the successor after both commit acknowledgements.
4. A byte, timing, or binding failure revokes the attempt. The coordinator stops both transports and exposes no partial successor.

A live worker can return the previous reply for identical request bytes. Conflicting duplicates, gaps, incorrect bindings, and pending-operation reentry fail the worker.

The native proof follows canonical initialization, turn opening, one pass/pass settlement, and close. The reference adapter loads the pinned proof bundles and normalizes that scope to the current boundary shape. Whole-match play uses fixed precommit observations and privately admits the two plans together. See [Reference input verification](gate-closure.md) and [Match runtime](match-runtime.md).

A close acknowledgement starts transport completion. The coordinator checks closed stdin, bounded output streams drained to natural EOF, successful exit and reap, and the original deadline. See [Runtime supervision](supervision.md).
