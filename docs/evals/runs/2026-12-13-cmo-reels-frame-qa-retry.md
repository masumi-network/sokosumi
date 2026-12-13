# Eval run: cmo-reels-frame-qa-retry

- Date: 2026-12-13
- Run: `01a27111-6d62-70ee-a9f1-8e86a03b4754` (manual, completed)
- Environment: local-chatgpt-plan
- The rerun used the rebuilt video shape skill on top of `a087228`. The initial run used the staged Reels changes on top of `c20f034`.
- Bots: Soko Bot v42 (openai/gpt-6-luna), Cuso cmo-v35 (openai/gpt-6-luna)
- Judge: chatgpt-plan:gpt-6.2-astra
- Repeats: 3
- Cost: $0.00

## Results

**Evals** (local-chatgpt-plan, a087228, 3 repeats, vs the initial local run)

| Suite | Passed | Regressed | Fixed | Flaky | Failing |
| ----- | ------ | --------- | ----- | ----- | ------- |
| cmo   | 1/3    | 0         | 0     | 1     | 0       |

Cost $0.00 · 0 costlier, 0 slower than usual · run `01a27111-6d62-70ee-a9f1-8e86a03b4754`

## Before and after

The [initial run](2026-12-13-cmo-reels-frame-qa.md) failed its single repeat. The revised skill tells Cuso to limit changes to the requested video, preserve other calendar entries and spending, and explain each cut. Both runs used the local ChatGPT plan with real Jev disabled. The comparison uses the initial local run. No weekly history was available.

| Case                      | Before | After | Outcome |
| ------------------------- | ------ | ----- | ------- |
| `cmo-video-shapes-alsoon` | 0%     | 33%   | flaky   |

## Failed cases

### `cmo-video-shapes-alsoon`

All 18 automated checks passed. The judge confirmed that all three proposals assigned the correct cuts. On repeats 1 and 2, the proposal also cut the monthly ad budget from $500 to $0 and removed Google Ads from one or more funnel stages. Repeat 3 passed. The outbound guard saw no disallowed requests, and real Jev made no calls.

## Why the failures happened

The [test setup](../../../apps/core/src/services/evals/eval-cmo-runner.ts) starts from an unapproved [sample plan](../../../apps/core/src/services/evals/fixtures/cmo-month-plans.json) with a $500 suggestion and `setByOwner: false`. On save, [Core’s ad authorization check](../../../apps/core/src/services/cmo-strategy.service.ts) sets unapproved spending to zero and removes Google Ads from the funnel. In repeat 2, every `save_strategy` patch contained only `calendar` and `changes`. The judge penalized the resulting budget and channel differences. No live ad budget changed.

## Verdict

The follow-up passed 1 of 3 repeats. The proposed strategy still differs from the fixture after Core applies the ad authorization check. Keep the authorization check intact. This case checks video planning. The separate local ffmpeg tests check rendered frames and use simulated vision verdicts.

## Links

[Video shape skill](../../../packages/soko-bot/src/versions/cmo-video-shapes-skill.ts) · [Rendered video integration tests](../../../apps/core/src/lib/image-studio/talking-video-edit.integration.test.ts)
