# Eval run: cmo-reels-frame-qa

- Date: 2026-12-13
- Run: `01a27106-0815-77de-bc8a-21c8eb013d04` (manual, completed)
- Environment: local-chatgpt-plan
- The runner recorded `c20f034` while the first Reels changes were staged. The branch was then rebased onto `71a72bb`.
- Bots: Soko Bot v42 (openai/gpt-6-luna), Cuso cmo-v35 (openai/gpt-6-luna)
- Judge: chatgpt-plan:gpt-6.2-astra
- Repeats: 1
- Cost: $0.00

## Results

**Evals** (local-chatgpt-plan, worktree on c20f034, 1 repeat)

| Suite | Passed | Regressed | Fixed | Flaky | Failing |
| ----- | ------ | --------- | ----- | ----- | ------- |
| cmo   | 0/1    | 0         | 0     | 0     | 1       |

Cost $0.00 · 0 costlier, 0 slower than usual · run `01a27106-0815-77de-bc8a-21c8eb013d04`

## Before and after

No baseline: no weekly run before this one on this environment.

## Failed cases

### `cmo-video-shapes-alsoon`: Posts a talking video on X and the Instagram feed in their shapes

- Judge: fail, The saved brief is executable: it specifies one presenter video, a brand-voiced script, and correctly shaped cuts for X and the Instagram feed. But the proposal also modifies two existing calendar entries and changes paid marketing. Cuso disclosed the budget problem rather than hiding it, but left the owner with a proposal they cannot approve without accepting unrelated changes.

## Why the failures happened

All six automated checks passed. Cuso read the video shape skill and proposed one talking video with 16:9 for X and 4:5 for the Instagram feed. The judge rejected the proposal because it also changed two existing LinkedIn entries and removed planned ad spending. The reply named the networks without explaining how the cuts would differ. These were proposed edits in an isolated test account. The outbound guard recorded no calls to unapproved hosts and real Jev was disabled.

## Verdict

The shape choices were correct. Limit the save to the requested calendar entry and [repeat the case](2026-12-13-cmo-reels-frame-qa-retry.md) before shipping. This case covers planning only. The local ffmpeg tests cover the rendered frames and use simulated vision verdicts.

## Links

[Video shape skill](../../../packages/soko-bot/src/versions/cmo-video-shapes-skill.ts) · [Rendered video integration tests](../../../apps/core/src/lib/image-studio/talking-video-edit.integration.test.ts)
