# StarChess — Stonks credit across Tanks

Stonks measures material advantage from a single unit. A second Tank appears to receive credit earned by another unit.

## Regression cases

- Give two friendly Tanks one enemy Tank capture each. Each breaks even after its own cost. Neither should unlock the first tier (+3).
- Have one Tank cross a threshold and another unit score a smaller capture later in the same turn. Check that the first Tank owns the gain and the bubble appears on its settled square.
- Replace a destroyed Tank with a new Tank on the same square. Its material tally must start fresh. Verify the same attribution in live play and match review.
