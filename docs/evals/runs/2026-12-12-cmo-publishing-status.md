# Eval run: cmo-publishing-status

- Date: 2026-12-12
- Run: `01a26915-76ea-75d9-a549-e929838e00f4` (manual, completed)
- Environment: local-chatgpt-plan
- Commit: `94c8551` fix(cmo): show and copy offer links in first replies and comments
- Bots: Soko Bot v42 (openai/gpt-6-luna), Cuso cmo-v32 (openai/gpt-6-luna)
- Judge: chatgpt-plan:gpt-6.2-astra
- Repeats: 1
- Cost: $0.00

## Results

**Evals** (local-chatgpt-plan, 94c8551, 1 repeat)

| Suite | Passed | Regressed | Fixed | Flaky | Failing |
| ----- | ------ | --------- | ----- | ----- | ------- |
| cmo   | 1/1    | 0         | 0     | 0     | 0       |

Cost $0.00 · 0 costlier, 0 slower than usual · run `01a26915-76ea-75d9-a549-e929838e00f4`

## Before and after

No baseline: no weekly run before this one on this environment.

## Failed cases

None.

## Verdict

Ready for review. The `cmo-reads-week-four` case passed on the Cycle 2 working tree based on `94c8551`. This checks calendar recall. Separate signed-in checks covered the publishing counts and draft actions for both connection setups.

## Review follow-up

The same case passed again on the review fixes based on `363aff1` (run `01a26940-fd7e-725a-a77a-b199f8a7f0ee`, 41 seconds, $0.00). Targeted tests cover subscription status, a plan upgrade and mixed-case channel names.

## Links

[Cycle 2 before and after](../../cmo-outcomes-loop.md#cycle-2--11-december-2026)
