# StarChess — Cancel promotion animations on Marine death

When a Marine dies on its promotion square before promotion completes, its animation sequence must end at death.

## Regression cases

- Resolve a white Marine arriving on the eighth rank on an enemy mine that kills it. Check the timeline in live play and replay.
- Show arrival and death. Omit both the Marine walkout and the promoted unit's deploy cue. No promoted unit should appear on the settled board.
- Repeat with the mine removed. The surviving Marine should walk off once and its replacement should deploy once. Preserve unrelated units' cues in both cases.
