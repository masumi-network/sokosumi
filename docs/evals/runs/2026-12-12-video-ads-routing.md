# Eval run: video-ads-routing

- Date: 2026-12-12
- Run: `01a267dc-b5a7-73ea-b16e-933fd94a8a5d` (manual, completed)
- Environment: local-chatgpt-plan
- Commit: `3656daa` feat(cmo): deepen Brand Brain research, crawling, and writer grounding (#9482), PR #9482
- Bots: Soko Bot v45 (openai/gpt-6-luna), Cuso cmo-v35 (openai/gpt-6-luna)
- Judge: chatgpt-plan:gpt-6.2-astra
- Repeats: 3
- Cost: $0.00

The checkout included uncommitted video changes on the recorded base commit. The local guard refused paid media.

## Results

**Evals** (local-chatgpt-plan, #9482, 3 repeats, vs earlier local run on #9482)

| Suite    | Passed | Regressed | Fixed | Flaky | Failing |
| -------- | ------ | --------- | ----- | ----- | ------- |
| soko-bot | 3/3    | 0         | 0     | 0     | 0       |

Cost $0.00 · 0 costlier, 0 slower than usual · run `01a267dc-b5a7-73ea-b16e-933fd94a8a5d`

## Before and after

Baseline: local run 01a267cf-d718-7692-86bd-8e385ae0e0d4 of 2026-12-12 (#9482).

| Case           | Before | After | Outcome |
| -------------- | ------ | ----- | ------- |
| `edited-short` | 33%    | 100%  | passing |

## Failed cases

None.

## Why the failures happened

All three short requests used MANAGE_WORK. Each called the edited video tool once and reported the refusal. The local plan used a stand-in for Jev.

## Verdict

Ready for review with the new versions opt-in. Paid delivery, real Jev routing and private product demonstrations remain unverified.

## Links

[Video architecture and costs](../../cmo-video-and-ads-architecture.md)
