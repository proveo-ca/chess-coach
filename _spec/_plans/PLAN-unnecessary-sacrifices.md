# StarChess — Unnecessary sacrifices

Investigate avoidable material losses. Start with Adjutant decisions until a reported game or replay identifies the exact position.

## Regression cases

- Save a turn as SCFEN with a threatened unit, a safe escape and a losing move. Give the losing line no compensating capture, promotion or Command Center benefit. Resolve both lines against the same enemy queue.
- Check that Adjutant preserves the unit when both lines otherwise achieve the same objective.
- Keep a control where giving up the unit is the only way to prevent a lethal Command Center hit. Adjutant should still take that sacrifice.
