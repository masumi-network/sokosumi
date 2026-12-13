# Eval run: cmo-editorial-pipeline

- Date: 2026-12-13
- Run: `01a270fb-a24a-73ee-b285-73e8d61b0105` (manual, completed)
- Environment: local-chatgpt-plan
- Base commit: `c20f034`. The local working tree included the pipeline changes.
- Bots: Soko Bot v42 (openai/gpt-6-luna), Cuso cmo-v36 (openai/gpt-6-luna)
- Judge: none recorded
- Repeats: 1
- Reported model cost: $0.08. The local plan used stand-ins with the Gateway blocked and real Jev disabled.

## Results

**Evals** (local-chatgpt-plan, 1 repeat)

| Suite | Passed | Regressed | Fixed | Flaky | Failing |
| ----- | ------ | --------- | ----- | ----- | ------- |
| cmo   | 2/2    | 0         | 0     | 0     | 0       |

Cost $0.08 · 0 costlier, 0 slower than usual · run `01a270fb-a24a-73ee-b285-73e8d61b0105`

## Before and after

No baseline: no weekly run before this one on this environment.

## Failed cases

None.

## Why the failures happened

Both cases passed. The strategy run recovered from a step timeout. One story planning track failed, leaving four themes with 12 assigned slots. The calendar planner filled the remaining slots using the shared brief.

## Verdict

The strategy produced four different headlines about workflow selection, approval, ownership and incident response. The Starter calendar kept all four examples and planned 268 posts against a floor of 264. The repeat check flagged none of the 152 entries. All four funnel steps were represented.

These results support the planning changes. The two cases do not grade finished captions or images. Synthetic tests cover destination selection, the editor’s private notes and the visual plan. No posts were published.

## Links

[Monthly workflow](../../../apps/cmo/agent-flows/making-the-month.md) and [strategy preview](../../../apps/cmo/user-flows/setup-strategy.md).
