# StarChess ML architecture

StarChess shares one simulation kernel across product play, Arena, and native learning.
The product and native paths apply their own admission contracts before using the same rules.
Game sessions own separate mineral banks, private causal events, and recipient observations.
The policy uses the recipient's observation and candidates to score proposals.
[Shared engine](engine-consolidation.puml) · [Recipient projections](recipient-production.md)

The browser opponent loads frozen Float64 policy and value weights in a CPU worker.
The native development runtime uses a Burn Flex model with 2,660 ordered features per candidate.
The native channel binds one model identity and owns the episode boundary.
[Browser worker](apps/starchess/architecture/ml-adjutant.puml) · [Native runtime](ml-runtime-architecture.puml)

Use the setup guide for independent model regeneration, paired evaluation, and the native and browser checks.
[ML setup](../ML_SETUP.md) · [Learning primer](https://github.com/proveo-ca/orrery/pull/12)
