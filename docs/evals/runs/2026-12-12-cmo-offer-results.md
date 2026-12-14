# Eval run: cmo-offer-results

- Date: 2026-12-12
- Run: `01a26957-aa73-7700-9149-3ddd7200d13d` (manual, completed)
- Environment: local-chatgpt-plan
- Tested the working tree based on `3b104e3`. Both local runs inherited the base commit reference.
- Bots: Soko Bot v42 (openai/gpt-6-luna), Cuso cmo-v36 (openai/gpt-6-luna)
- Judge: chatgpt-plan:gpt-6.2-astra
- Repeats: 3
- Cost: $0.00

## Results

**Evals** (local-chatgpt-plan, 3 repeats, compared with the first local run)

| Suite | Passed | Regressed | Fixed | Flaky | Failing |
| ----- | ------ | --------- | ----- | ----- | ------- |
| cmo   | 3/3    | 0         | 1     | 0     | 0       |

- ▲ `cmo-weekly-review-last-week` 0% → 100%

Cost $0.00 · 0 costlier, 0 slower than usual · run `01a26957-aa73-7700-9149-3ddd7200d13d`

## Before and after

The baseline was local run 01a2694b-bd19-74bc-9ed6-edd529cf5df0 of 2026-12-12.

| Case                          | Before | After | Outcome |
| ----------------------------- | ------ | ----- | ------- |
| `cmo-weekly-review-last-week` | 0%     | 100%  | fixed   |

## Failed cases

None.

## Why the failures happened

The first run credited the demo post with all 12 clicks but skipped the post statistics check. Its final reply omitted the verdict. After the weekly instructions required both, all three repeats passed.

## Verdict

Ready for review. The local case tested weekly demand against reach, with no connected analytics account. Real Jev made zero calls. It did not measure live traffic or sales.

## Case

[Weekly fixture](../../../apps/core/src/services/evals/eval-cmo-weekly-review.ts)
