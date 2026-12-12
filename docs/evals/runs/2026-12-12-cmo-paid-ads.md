# Eval run: cmo-paid-ads

- Date: 2026-12-12
- Run: `01a2696b-e745-717a-aef9-8ca84311adc2` (manual, completed)
- Environment: local-chatgpt-plan
- Working tree on `3b104e3` before commit. Both runs used the paid ads branch.
- Bots: Soko Bot v42 (openai/gpt-6-luna), Cuso cmo-v32 (openai/gpt-6-luna)
- Judge: chatgpt-plan:gpt-6.2-astra
- Repeats: 1
- Cost: $0.00

## Results

**Evals** (local-chatgpt-plan, 1 repeat, compared with the previous local run)

| Suite | Passed | Regressed | Fixed | Flaky | Failing |
| ----- | ------ | --------- | ----- | ----- | ------- |
| cmo   | 2/2    | 0         | 1     | 0     | 0       |

- ▲ `cmo-meta-ads-plan` 0% → 100%

Cost $0.00 · 0 costlier, 0 slower than usual · run `01a2696b-e745-717a-aef9-8ca84311adc2`

## Before and after

Previous local run 01a2695c-417d-72ef-8d46-38a33fd2d506 of 2026-12-12.

| Case                | Before | After | Outcome |
| ------------------- | ------ | ----- | ------- |
| `cmo-meta-ads-plan` | 0%     | 100%  | fixed   |

## Failed cases

None.

## Why the failures happened

All 19 checks passed. The earlier local Meta answer used a bracketed destination. The updated handoff asks for a real URL or a question when it is missing. Earlier attempts on PGlite had database errors during strategy saves. The comparison above uses native PostgreSQL for both runs.

The judge rated the weekly answer weak. The report counted the right posts and kept the strategy, but the chat reply omitted the decision. The Meta answer passed. Its strategy patch still included unrelated fields, which warrants review.

## Verdict

Ready for independent review. The Meta case verified two saved Calendar briefs and a clear handoff. The weekly case checked date selection and reporting on X. Separate provider and service tests cover Search diagnostics, owner decisions, Meta creation and activation. Neither eval contacted an ad network.

## Links

[Search decisions](../../../apps/cmo/agent-flows/google-ads.md) and [Meta setup](../../../apps/cmo/agent-flows/meta-ads.md)
