# Eval run: strategy-memo-effort

- Date: 2026-12-12
- Run: `01a26843-156f-7672-9a85-bc163459587b` (manual, completed)
- Environment: local-chatgpt-plan
- Commit: `161a7af` fix(core): fit strategy memos to budget and lower routine event effort
- Bots: Soko Bot v42 (openai/gpt-6-luna), Cuso cmo-v32 (openai/gpt-6-luna)
- Judge: none recorded
- Repeats: 1
- Cost: $0.00

## Results

**Evals** (local-chatgpt-plan, 161a7af, 1 repeat, vs local run c7ea233)

| Suite | Passed | Regressed | Fixed | Flaky | Failing |
| ----- | ------ | --------- | ----- | ----- | ------- |
| cmo   | 1/1    | 0         | 0     | 0     | 0       |

Cost $0.00 · 0 costlier, 0 slower than usual · run `01a26843-156f-7672-9a85-bc163459587b`

## Before and after

The CLI labels its comparison run as weekly. The [earlier manual run](2026-12-12-thinking-effort.md) used the same local plan. Both runs passed `cmo-strategy-one-pillar-claims` on deterministic checks. The earlier run took 332 seconds and fell back to direct compilation after a memo timeout. This run took 316 seconds and completed both memo stages.

| Memo stage | Effort | Total output tokens | Reasoning tokens within output |
| ---------- | ------ | ------------------- | ------------------------------ |
| Strategist | Medium | 1,562               | 304                            |
| Critic     | Medium | 1,086               | 73                             |

Core recorded both calls on `openai/gpt-6.2-sol`. The local plan removes `max_output_tokens`, so the observed totals show how much each call used. The unit test checks that Core sends the 4,000-token limit for both stages. The final writer keeps high effort and 32,000 tokens.

## Failed cases

None.

## Why the failures happened

Industry research failed, as in the earlier run. After repair, Core still flagged the wording of a funnel goal and insufficient supporting facts for a pillar. These checks are separate from the case's claim diversity checks.

## Verdict

Keep medium effort for both memo stages. They completed within the existing deadlines in this run. One sample cannot establish a latency improvement or predict Gateway cost. The outbound guard recorded zero calls to disallowed hosts.

## Links

[PR #9496](https://github.com/masumi-network/sokosumi/pull/9496) · [Reasoning policy](../../soko-bot-thinking-effort.md)
