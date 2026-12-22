# Eval run: cuso-reference-films

- Date: 2026-12-22
- Run: `01a29b93-5c4b-7658-904f-4ae6d44bd66f` (manual, completed)
- Environment: local-chatgpt-plan-real-jev
- Commit: `799c2a4` test(cmo): verify reference cuts wait for review after a failed check
- Bots: Soko Bot v42 (openai/gpt-6-luna), Cuso cmo-v46 (openai/gpt-6-luna)
- Judge: chatgpt-plan:gpt-6.2-astra
- Repeats: 1
- Cost: $0.00

## Results

**Evals** (local-chatgpt-plan-real-jev, 799c2a4, 1 repeat, vs weekly run no commit)

| Suite | Passed | Regressed | Fixed | Flaky | Failing |
| ----- | ------ | --------- | ----- | ----- | ------- |
| cmo   | 8/8    | 0         | 0     | 0     | 0       |

Cost $0.00 · 0 costlier, 0 slower than usual · run `01a29b93-5c4b-7658-904f-4ae6d44bd66f`

## Before and after

Baseline: weekly run 01a29b68-fa75-75b8-b113-221cac6a206e of 2026-12-22 (no commit).

Every case passed as often as in the baseline.

## Failed cases

None.

## Why the failures happened

All eight cases passed after integrating #9937 and #9949. The previous local run also passed all eight. The judge noted that Cuso could explain TikTok consent and the intended posting day more clearly. The multi-channel edit needed two corrections before Cuso verified one complete entry. The proposed launch posts could give a clearer route to the demo. Claims about approvals should cover only the requested plan.

Earlier attempts exposed incomplete presenter briefs and an inconsistent draft fixture. The two editors now share the same instructions for a talking video. The fixture supplies a real Instagram slot and applies Core's normal rule for unapproved ads before editing. A separate multi-channel request sometimes fell into delegation when the classifier combined its votes. The candidate now describes several destinations for one deliverable as one job. All three targeted repeats passed before the integrated run. The assertions and rubrics are unchanged.

## Verdict

Keep the version opt-in. Cuso paused production without stopping scheduled posts. It requested missing footage before starting a reference edit. The isolated workspace refused the presenter generation as intended and Cuso reported that it had not started. No paid media was generated.

The local run used `SOKO_BOT_PLAN_REAL_JEV=1` with 40 real calls, zero failed calls, $0.0027 in Jev costs and zero requests outside the allowed hosts. The table rounds cost to cents. The comparison uses the previous local run. The isolated database has no production weekly baseline.

The default stays `cmo-v42`. No deployed bot moved. Before wider use, test file import, editing, review and delivery in a hosted workspace with authorized footage.

## Links

[PR #9946](https://github.com/masumi-network/sokosumi/pull/9946) · [Production pause in #9937](https://github.com/masumi-network/sokosumi/pull/9937) · [Video review in #9949](https://github.com/masumi-network/sokosumi/pull/9949)
