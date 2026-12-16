# StarChess — Resolve Marine gas before deploy

When a Marine spends gas to leave a deploy target in the same phase, resolve its `stimStep` before placing the incoming unit.

## Regression cases

- Place a white Command Center on e1 and a white Marine on e2 with e3 clear. Queue a legal deploy onto e2 and a Marine gas step from e2 to e3 in the same phase.
- Resolve both submission orders. The Marine survives on e3, the deployed unit survives on e2 and neither produces a death event.
- Place a white Command Center on d4 and a black Marine on e4. White deploys on e4 while the Marine steps to e3. Both must survive, regardless of side priority.
- Repeat without the gas step. The ordinary deploy rule for an occupied square still applies.
