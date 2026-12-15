# Eval run: thinking-effort

- Date: 2026-12-12
- Run: `01a26817-6879-76ad-b814-9a018889468e` (manual, completed)
- Environment: local-chatgpt-plan
- Commit: `c7ea233` feat(core): route reasoning effort by turn and Cuso phase
- Bots: Soko Bot v42 (openai/gpt-6-luna), Cuso cmo-v32 (openai/gpt-6-luna)
- Judge: chatgpt-plan:gpt-6.2-astra
- Repeats: 1
- Cost: $0.00

## Results

**Evals** (local-chatgpt-plan, c7ea233, 1 repeat)

| Suite    | Passed | Regressed | Fixed | Flaky | Failing |
| -------- | ------ | --------- | ----- | ----- | ------- |
| soko-bot | 3/3    | 0         | 0     | 0     | 0       |
| cmo      | 5/5    | 0         | 0     | 0     | 0       |

Cost $0.00 · 0 costlier, 0 slower than usual · run `01a26817-6879-76ad-b814-9a018889468e`

## Before and after

This isolated database has no weekly baseline. All five Cuso cases also passed in the [earlier local harness run](2026-12-12-cuso-harness.md). Times below include the whole case. One sample per case cannot isolate the effect of effort.

| Case                             | Earlier | This run |
| -------------------------------- | ------- | -------- |
| `launch-plan-weekly-nudge`       | No data | 126 s    |
| `board-question`                 | No data | 34 s     |
| `ambiguous-request`              | No data | 46 s     |
| `cmo-strategy-one-pillar-claims` | 277 s   | 332 s    |
| `cmo-month-linkedin-openings`    | 156 s   | 211 s    |
| `cmo-inline-rewrite`             | 55 s    | 50 s     |
| `cmo-brand-fit`                  | 57 s    | 59 s     |
| `cmo-talking-video`              | 67 s    | 91 s     |

## Failed cases

None. The strategy and month cases used deterministic checks. The judge rated five other cases pass and one weak. A weak verdict counts as a pass under the eval rules.

## Why the failures happened

The run had three caveats.

- Industry research failed and the optional strategy memo timed out. Direct compilation produced a strategy that passed the pillar checks. Core still flagged Instagram cadence and a funnel goal after repair.
- The month run used low effort for production and high for review. A claim check failed and Core removed an unconfirmed claim.
- The talking-video judge again flagged unclear TikTok posting limitations. This time the spoken script also lacked a concrete next step.

## Verdict

Keep the change in draft. The run exercised all three tiers. The complex delegation turn recorded 516 reasoning tokens within 2,407 output tokens. The outbound guard recorded zero calls to disallowed hosts. The plan used stand-ins for Jev and non-OpenAI models. The zero Gateway cost gives no estimate of production spend. Check strategy timeouts, cache reads and cost before claiming a speed or quality improvement.

## Links

[Reasoning policy and provider mapping](../../soko-bot-thinking-effort.md)
