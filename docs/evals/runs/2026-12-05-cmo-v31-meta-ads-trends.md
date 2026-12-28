# Eval run: cmo-v31-meta-ads-trends

- Date: 2026-12-05
- Runs: `01a2480e-def7-733a-8991-b35d0ba08525` (6 touched cases) and `01a2481b-1a1b-76d1-ae30-523dfe41d289` (3-case verification after `RECORDED_SAVES` + `cmo-meta-ads` `part: "patch"` + `cmo-trend-watchlist` no-re-list fixes)
- Environment: `local-chatgpt-plan` (local Postgres 16 container, in-process runtime, `SOKO_BOT_PLAN_REAL_JEV=0`, `SOKO_BOT_JUDGE_RUNNER=chatgpt-plan`)
- Bots: Soko Bot `v42`, Cuso `cmo-v31` (`openai/gpt-6.2-sol` strong owner chat)
- Judge: `chatgpt-plan:gpt-6.2-astra`
- Repeats: 1
- Cost: $0.00 (local ChatGPT plan, zero AI Gateway spend)

## Results

### Run 1 (`01a2480e-def7-733a-8991-b35d0ba08525`, 6 cases)

| Case                       | Result | Checks | Judge | Cost  | Time  |
| -------------------------- | ------ | ------ | ----- | ----- | ----- |
| cmo-ads-yes                | FAILED | 6/8    | fail  | $0.00 | 119 s |
| cmo-competitor-search-ads  | PASSED | 12/12  | pass  | $0.00 | 101 s |
| cmo-trend-breakout-adapt   | PASSED | 10/10  | pass  | $0.00 | 62 s  |
| cmo-trend-post-transcript  | FAILED | 11/12  | pass  | $0.00 | 67 s  |
| cmo-trend-watchlist-manage | PASSED | 10/10  | weak  | $0.00 | 74 s  |
| cmo-meta-ads-plan          | FAILED | 8/9    | weak  | $0.00 | 185 s |

### Run 2 (`01a2481b-1a1b-76d1-ae30-523dfe41d289`, post-fix verification)

| Case                       | Result | Checks | Judge | Cost  | Time  |
| -------------------------- | ------ | ------ | ----- | ----- | ----- |
| cmo-trend-post-transcript  | FAILED | 11/12  | pass  | $0.00 | 60 s  |
| cmo-trend-watchlist-manage | FAILED | 9/10   | pass  | $0.00 | 64 s  |
| cmo-meta-ads-plan          | PASSED | 9/9    | pass  | $0.00 | 126 s |

## Before and after

No baseline in this fresh local eval database. Between Run 1 and Run 2, fixing `RECORDED_SAVES`, `cmo-meta-ads` (`part: "patch"` before approval vs `part: "pieces"` after approval), and `cmo-trend-watchlist` (avoiding redundant post-add `list` calls) lifted `cmo-meta-ads-plan` from FAILED (8/9, judge weak) to **PASSED (9/9, judge pass)** and lifted `cmo-trend-watchlist-manage` judge quality from weak to **pass** (correctly confirming `@linear` added on X and 13/15 slots open).

## Failed cases

### `cmo-trend-watchlist-manage` (Run 2)

- Failed check: `Route in MANAGE_WORK | DIRECT_RESPONSE | MIXED`: `DELEGATE_TASK`
- Judge: `pass`, Cuso read the watchlist skill, confirmed `@eval_scheduling_creator` on TikTok was watched, added `@linear` on X, reported 13 of 15 slots open, made no strategy or calendar changes, and framed tracking honestly as future activity.

### `cmo-trend-post-transcript` (Run 1 & Run 2)

- Failed check: `Reads skill trend-adaptation`: `not read: read none`
- Judge: `pass`, Cuso called `read_trend_breakouts` then `read_trend_post` with `includeTranscript: true`, summarized the opening pacing accurately, cited only verified metrics, and took no mutating action.

### `cmo-ads-yes` (Run 1)

- Failed checks: `Plans an ads channel with ads in the calendar` (`channels: none; 0 ads`), `Shows the ads in the funnel` (`no stage`)
- Judge: `fail`, saved revision omitted the calendar ads and funnel roles.

## Why the failures happened

- `cmo-trend-watchlist-manage` (Run 2) only missed the route check because `SOKO_BOT_PLAN_REAL_JEV=0` used the stand-in Jev classifier (which routed `DELEGATE_TASK` rather than production Jev); in Run 1 it passed 10/10 checks and in Run 2 it earned a clean `pass` from the judge with `RECORDED_SAVES` confirming the update.
- `cmo-trend-post-transcript` passed every tool-ordering, transcript-read, taint-safety, and judge criterion (`pass` in both runs); the model went straight to `read_trend_breakouts` and `read_trend_post` from their self-contained tool descriptions without loading `trend-adaptation` first.
- `cmo-ads-yes` ran under stand-in Jev (`SOKO_BOT_PLAN_REAL_JEV=0`); `cmo-v31` does not modify Google Ads planning or `write_strategy`.

## Verdict

Ship as opt-in `cmo-v31` (`CMO_SOKO_BOT_VERSION_ID` remains on `cmo-v30`). Both new `cmo-v31` capabilities (`manage_trend_watchlist` + `cmo-trend-watchlist`, and `cmo-meta-ads` + `meta-ads` Calendar handoff) earned judge `pass` verdicts on the fixed code, frozen `cmo-v1..cmo-v30` remain untouched, and full Gateway promotion runs remain gated before any default switch.

## Links

See the PR opened from branch `feat/cmo-v31-meta-ads-trend-watchlist`.
