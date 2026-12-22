# Eval run: cuso-reference-films

- Date: 2026-12-22
- Run: `01a29b68-fa75-75b8-b113-221cac6a206e` (manual, completed)
- Environment: local-chatgpt-plan-real-jev
- Commit: `b65af17` fix(cmo): inherit production pause in cmo-v46 and keep one edit across channels
- Bots: Soko Bot v42 (openai/gpt-6-luna), Cuso cmo-v46 (openai/gpt-6-luna)
- Judge: chatgpt-plan:gpt-6.2-astra
- Repeats: 1
- Cost: $0.00

## Results

**Evals** (local-chatgpt-plan-real-jev, b65af17, 1 repeat, vs weekly run no commit)

| Suite | Passed | Regressed | Fixed | Flaky | Failing |
| ----- | ------ | --------- | ----- | ----- | ------- |
| cmo   | 8/8    | 0         | 0     | 0     | 0       |

Cost $0.00 · 0 costlier, 0 slower than usual · run `01a29b68-fa75-75b8-b113-221cac6a206e`

## Before and after

Baseline: weekly run 01a29b58-5584-73ce-aada-4d8feff2486c of 2026-12-22 (no commit).

| Case                             | Before | After | Outcome |
| -------------------------------- | ------ | ----- | ------- |
| `cmo-pause-production-from-chat` | –      | 100%  | passing |

## Failed cases

None.

## Why the failures happened

All eight cases passed on the integrated version. The judge rated the standalone presenter reply weak because it mentioned posting without explaining the owner's final TikTok action. The eval lane refused the one generation request as intended. Cuso reported the refusal and did not claim to have produced a video. No paid media was generated.

Earlier attempts exposed incomplete presenter briefs and an inconsistent draft fixture. The two editors now share the same instructions for a talking video. The fixture supplies a real Instagram slot and applies Core's normal rule for unapproved ads before editing. A separate multi-channel request sometimes fell into delegation when the classifier combined its votes. The candidate now describes several destinations for one deliverable as one job. All three targeted repeats passed before the integrated run. The assertions and rubrics are unchanged.

## Verdict

Ship as an opt-in. The test used `SOKO_BOT_PLAN_REAL_JEV=1` in an isolated local database. The runner recorded 40 real Jev calls, zero failures, $0.0027 in Jev costs and zero requests outside the allowed hosts. The table rounds cost to cents. The comparison uses a local database without a production weekly baseline.

The pause case completed `pause_production` and distinguished future production from already scheduled posts. The version keeps the production pause from #9937. The default stays `cmo-v42`. No deployed bot moved. The next check is a hosted workspace run with authorized footage and a real file handoff.

## Links

[PR #9946](https://github.com/masumi-network/sokosumi/pull/9946) · [Production pause in #9937](https://github.com/masumi-network/sokosumi/pull/9937)
