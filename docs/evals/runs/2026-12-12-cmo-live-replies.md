# Eval run: cmo-live-replies

- Date: 2026-12-12
- Run: `01a26975-6975-7109-8e2d-55020e28c01c` (manual, completed)
- Environment: local-chatgpt-plan
- Commit: `541751b` perf(core): keep the open Calendar off Composio and cut its CPU (#9504), PR #9504
- Bots: Soko Bot v42 (openai/gpt-6-luna), Cuso cmo-v32 (openai/gpt-6-luna)
- Judge: chatgpt-plan:gpt-6.2-astra
- Repeats: 1
- Cost: $0.00

## Results

**Evals** (local-chatgpt-plan, #9504, 1 repeat)

| Suite | Passed | Regressed | Fixed | Flaky | Failing |
| ----- | ------ | --------- | ----- | ----- | ------- |
| cmo   | 1/1    | 0         | 0     | 0     | 0       |

Cost $0.00 · 0 costlier, 0 slower than usual · run `01a26975-6975-7109-8e2d-55020e28c01c`

## Before and after

No baseline: no weekly run before this one on this environment.

## Failed cases

None.

## Why the failures happened

No failed cases. The outbound guard recorded zero calls to unapproved hosts.

## Verdict

Calendar recall passed on the Cycle 3 working tree. The CLI records the base commit. This case checks calendar reading. Separate provider tests and a signed-in walkthrough cover first replies.

## Links

[Cycle 3 evidence](../../cmo-outcomes-loop.md#cycle-3--12-december-2026)
