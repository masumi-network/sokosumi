# Eval run: cuso-harness

- Date: 2026-12-12
- Run: `01a267ed-868e-76d1-a004-025990962cb8` (manual, completed)
- Environment: local-chatgpt-plan
- Commit: `a631c28` chore: merge origin/main into feat/codex-arch-and-harness
- Bots: Soko Bot v42 (openai/gpt-6-luna), Cuso cmo-v32 (openai/gpt-6-luna)
- Judge: chatgpt-plan:gpt-6.2-astra
- Repeats: 1
- Cost: $0.00

## Results

**Evals** (local-chatgpt-plan, a631c28, 1 repeat)

| Suite | Passed | Regressed | Fixed | Flaky | Failing |
| ----- | ------ | --------- | ----- | ----- | ------- |
| cmo   | 5/5    | 0         | 0     | 0     | 0       |

Cost $0.00 · 0 costlier, 0 slower than usual · run `01a267ed-868e-76d1-a004-025990962cb8`

## Before and after

The comparison uses the local talking-video repeats from `01a267cf-d477-71eb-abcc-02b0a8ad5d6e`. Only that case has a baseline. It passed all three repeats and passed again here. The CLI labels that manual run as weekly. These results measure local behavior only.

| Case                             | Before | After | Outcome |
| -------------------------------- | ------ | ----- | ------- |
| `cmo-strategy-one-pillar-claims` | –      | 100%  | passing |
| `cmo-month-linkedin-openings`    | –      | 100%  | passing |
| `cmo-inline-rewrite`             | –      | 100%  | passing |
| `cmo-brand-fit`                  | –      | 100%  | passing |

## Failed cases

None.

## Why the failures happened

All five cases passed. The judge graded the talking-video reply weak because it mentioned a disconnected account without clarifying the posting limitation. Cuso correctly said that generation did not start. The workspace deliberately refuses paid generation.

## Verdict

Ready for review. The rewrite stayed in chat and the outbound guard recorded zero disallowed calls. A stand-in answered Jev questions, so these results do not measure production routing accuracy or Gateway costs.

## Links

[PR #9488](https://github.com/masumi-network/sokosumi/pull/9488) and [audit](../../cmo-harness-audit.md)
