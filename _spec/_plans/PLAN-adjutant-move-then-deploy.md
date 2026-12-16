# StarChess — Adjutant move then deploy

Adjutant can block its own move by deploying early. Investigate whether it also overlooks deploy in the second gas phase (`F`) when no move conflicts.

## Regression cases

- Give Adjutant enough resources to deploy and a friendly unit occupying the best deploy square. Make moving that unit away the best classical action (`C`). Check that it moves first, then deploys on the vacated square in `F`.
- Resolve the queue and verify both units survive on their intended squares. Charge the deploy cost once.
- Test an open deploy square with the first gas phase (`B`) already used and enough gas left for `F`. Adjutant should choose a beneficial legal deploy even without a preceding move to clear the square.
- Retain coverage for useful `B` deploys that leave the planned move clear.
