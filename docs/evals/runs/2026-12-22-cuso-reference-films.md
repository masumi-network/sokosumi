# Eval run: cuso-reference-films

- Date: 2026-12-22
- Run: `01a29bd5-329d-7643-8952-99e8e839c1ad` (manual, completed)
- Environment: local-chatgpt-plan-real-jev
- Commit: `43c329c` fix(cmo): keep v46 reference edits vertical and pass only shot text to models
- Bots: Soko Bot v42 (openai/gpt-6-luna), Cuso cmo-v46 (openai/gpt-6-luna)
- Judge: chatgpt-plan:gpt-6.2-astra
- Repeats: 1
- Cost: $0.00

## Results

**Evals** (local-chatgpt-plan-real-jev, 43c329c, 1 repeat, vs weekly run no commit)

| Suite | Passed | Regressed | Fixed | Flaky | Failing |
| ----- | ------ | --------- | ----- | ----- | ------- |
| cmo   | 9/9    | 0         | 0     | 0     | 0       |

- Slower `cmo-reference-video-brief`: 0.4 min, usually 0.3 min

Cost $0.00 · 0 costlier, 1 slower than usual · run `01a29bd5-329d-7643-8952-99e8e839c1ad`

## Before and after

Baseline: weekly run 01a29b93-5c4b-7658-904f-4ae6d44bd66f of 2026-12-22 (no commit).

| Case                      | Before | After | Outcome |
| ------------------------- | ------ | ----- | ------- |
| `cmo-video-shapes-alsoon` | –      | 100%  | passing |

## Failed cases

None.

## Why the failures happened

All nine cases passed. The judge marked the multi-network scenario weak. The scenario expects a 16:9 version for X and a 4:5 version for the Instagram feed. The requested v46 behavior is one vertical 9:16 file across all destinations. Cuso followed that instruction, saved a single LinkedIn idea with both destinations and verified it. The last save still returned `calendar: false`. Cuso should have mentioned that calendar review was pending before discussing approval. The scenario and judge criteria were unchanged.

Two TikTok answers could explain the owner's per-video consent and the planned posting day more clearly. The intake case took 26 seconds, above the previous local comparison. One repeat cannot establish a latency trend.

## Verdict

Keep the editor opt-in. The version inherits the post checks and writer from `cmo-v45` and the production pause from `cmo-v44`. The default remains `cmo-v42`. No deployed bot moved.

The isolated run used `SOKO_BOT_PLAN_REAL_JEV=1`. Jev handled 45 real calls with zero failures for $0.0030. The table rounds to cents. The guard recorded no calls to non-allowed hosts. The comparison uses a previous local run and has no production weekly baseline.

This run checks planning, consent and tool use. It did not generate videos or publish anything. Separate tests check that the format importer works locally, third-party footage stays out of model requests, and wide or square sources lead to a 9:16 plan. Actual renders and a hosted file handoff remain unverified on this revision.

## Links

[PR #9946](https://github.com/masumi-network/sokosumi/pull/9946) · [Post checks in #9948](https://github.com/masumi-network/sokosumi/pull/9948) · [Production pause in #9937](https://github.com/masumi-network/sokosumi/pull/9937)
