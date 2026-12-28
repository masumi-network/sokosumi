# Eval run: cmo-main-topics

- Date: 2026-12-20
- Runs (manual, completed, local database `soko_main_topics` built from the branch schema):
  - `01a29155-2399-7739-97b8-e16d9deccb68`: `cmo-month-calendar-nmkr-io-steady`
  - `01a29157-8494-71ca-a45d-d99b6d923ba3`: `cmo-month-calendar-nmkr-io-active`, `cmo-month-calendar-entry-fyi-steady`
- Environment: `local-chatgpt-plan-real-jev` (local, ChatGPT plan + real Jev)
- Commit: `fix/cmo-posts-stay-on-main-topics` (`0e07c43451`)
- Bots: none; Core's month planner with the frozen cmo-v22 plans
- Judge: none (mechanical checks only)
- Repeats: 1
- Cost: $0.00 for models (ChatGPT plan); real Jev about $0.0001

## Results

| Case                                  | Result | Duration | Written                                       |
| ------------------------------------- | ------ | -------- | --------------------------------------------- |
| `cmo-month-calendar-nmkr-io-steady`   | PASSED | 90s      | 128 entries, 222 posts (floor 216), 0 repeats |
| `cmo-month-calendar-nmkr-io-active`   | FAILED | 113s     | 186 entries, 330 posts (floor 324), 0 repeats |
| `cmo-month-calendar-entry-fyi-steady` | PASSED | 102s     | 126 entries, 220 posts (floor 216), 0 repeats |

No calendar ended with a post still off topic (`offTopic` absent from every `cmo_month_calendar` log). The frozen eval projects have no industry research, so only the Product rule ran here: every Product, product-led and promotional post names the business or one of its products or offers. The main-topic rule needs saved research with `mainTopics`, and no eval case writes one yet; unit tests cover it (see the PR).

## Before and after

Baseline: `2026-12-17-cmo-post-pipeline-flaws.md` and `2026-12-17-cmo-waitlist-pipeline-fixes.md`, where `cmo-month-calendar-nmkr-io-steady` passed with 128 entries, 222 posts and 0 repeats. Same result here. `cmo-month-calendar-nmkr-io-active` has no recent baseline; it passed 1 of 2 on cmo-v23 (`2026-11-25-cmo-v23.md`).

## Failed cases

### `cmo-month-calendar-nmkr-io-active`: Plans nmkr.io's Growth month after payment

- Failed check: Every pillar and approach at its share, in the month and on every network: "tiktok: product-led is 20% of the mix but 6 of 21 pieces (29%); make it about 4. · tiktok: social-proof is 10% of the mix but 0 of 21 pieces (0%); make it about 2."

## Why the failures happened

Core assigns each slot's network, pillar and approach before any model call (`cmoMonthSlate`). This PR does not change that step: it adds a `topic` to each written entry and sends off-topic entries through the existing rewrite rounds, which keep the slot's approach and never drop an entry. The TikTok approach split comes from the slate, so the failure is not caused by this change. The other six checks passed, including 0 of 190 repeated points and 4 of 4 examples kept.

## Verdict

Ship. The planner still writes the whole month above the floor with no repeats, and the new check left no post off topic.

## Links

The PR that adds main topics to Cuso's research and month.
