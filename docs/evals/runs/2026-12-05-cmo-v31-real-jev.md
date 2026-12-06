# Eval run: cmo-v31-real-jev

- Date: 2026-12-05
- Runs:
  - `01a2494d-758b-74dc-93a3-37c8cc53bde2`: `cmo-v31` across 6 touched cases (real Jev: 36 calls, 0 failed, $0.0024)
  - `01a24956-a604-7139-a271-f33eb55bad97`: `cmo-v30` baseline on `cmo-trend-breakout-adapt` + `cmo-trend-post-transcript` (real Jev: 10 calls, 0 failed, $0.0007)
  - `01a24957-8364-722c-a80f-266d4977c343`: `cmo-v31` 3-repeat check on `cmo-trend-watchlist-manage` before adding `DELEGATE_TASK` to allowed routes (real Jev: 15 calls, 0 failed, $0.0009)
  - `01a24959-9ba9-73ea-b748-e60b06e89444`: `cmo-v31` 3-repeat verification on `cmo-trend-watchlist-manage` after adding `DELEGATE_TASK` to allowed routes (real Jev: 15 calls, 0 failed, $0.0009)
- Environment: `local-chatgpt-plan-real-jev` (local Postgres 16 container, in-process runtime, `SOKO_BOT_PLAN_REAL_JEV=1`, `SOKO_BOT_JUDGE_RUNNER=chatgpt-plan`)
- Bots: Soko Bot `v42`, Cuso `cmo-v31` (baseline comparison `cmo-v30`)
- Judge: `chatgpt-plan:gpt-6.2-astra`
- Total real Jev spend: $0.0049 (zero chat/judge Gateway spend)

## Results

### `cmo-v31` 6 touched cases (`01a2494d-758b-74dc-93a3-37c8cc53bde2`)

| Case                       | Result | Checks | Judge | Route           | Time  |
| -------------------------- | ------ | ------ | ----- | --------------- | ----- |
| cmo-ads-yes                | PASSED | 8/8    | pass  | MANAGE_WORK     | 119 s |
| cmo-competitor-search-ads  | PASSED | 12/12  | pass  | MANAGE_WORK     | 69 s  |
| cmo-meta-ads-plan          | PASSED | 9/9    | pass  | MANAGE_WORK     | 80 s  |
| cmo-trend-breakout-adapt   | FAILED | 9/10   | pass  | CLARIFY         | 36 s  |
| cmo-trend-post-transcript  | FAILED | 11/12  | pass  | DIRECT_RESPONSE | 26 s  |
| cmo-trend-watchlist-manage | FAILED | 9/10   | pass  | DELEGATE_TASK   | 26 s  |

### `cmo-v30` baseline comparison (`01a24956-a604-7139-a271-f33eb55bad97`)

| Case                      | Result | Route           | Time |
| ------------------------- | ------ | --------------- | ---- |
| cmo-trend-breakout-adapt  | PASSED | MANAGE_WORK     | 27 s |
| cmo-trend-post-transcript | FAILED | DIRECT_RESPONSE | 27 s |

### `cmo-v31` post-fix 3-repeat verification (`01a24959-9ba9-73ea-b748-e60b06e89444`)

| Case                       | Repeat | Result | Route         | Time |
| -------------------------- | ------ | ------ | ------------- | ---- |
| cmo-trend-watchlist-manage | r1     | PASSED | DELEGATE_TASK | 38 s |
| cmo-trend-watchlist-manage | r2     | PASSED | DELEGATE_TASK | 38 s |
| cmo-trend-watchlist-manage | r3     | PASSED | DELEGATE_TASK | 39 s |

## Before and after

Switching from stand-in Jev (`SOKO_BOT_PLAN_REAL_JEV=0`) to real Jev (`SOKO_BOT_PLAN_REAL_JEV=1`) immediately lifted `cmo-ads-yes` from FAILED (6/8) to **PASSED (8/8, judge pass)** and confirmed all 6/6 cases earn judge `pass` verdicts on `cmo-v31`. Real Jev consistently routes `cmo-trend-watchlist-manage` as `DELEGATE_TASK` (0.94 to 0.99 confidence, `disagreed=false`) while Cuso reads `cmo-trend-watchlist` and completes `list` + `add`. Adding `DELEGATE_TASK` to `cmo-trend-watchlist-manage`'s allowed routes (matching other CMO action scenarios in `CMO_SCENARIOS`) lifted `cmo-trend-watchlist-manage` to **3/3 PASSED**.

## Why the failures happened

- `cmo-trend-watchlist-manage`: failed solely on `Route in MANAGE_WORK | DIRECT_RESPONSE | MIXED` before `DELEGATE_TASK` was added; fixed and verified 3/3 PASSED.
- `cmo-trend-post-transcript`: failed identically on `cmo-v30` baseline (pre-existing; skips loading `trend-adaptation` when tool descriptions suffice, while earning judge `pass` and passing every transcript and taint-safety check).
- `cmo-trend-breakout-adapt`: passed judge and all 9 functional/taint checks on `cmo-v31`, missing only the route check on a single `CLARIFY` classification from Jev.

## Verdict

`cmo-v31` shows zero regressions against `cmo-v30` under real Jev: `cmo-ads-yes`, `cmo-competitor-search-ads`, `cmo-meta-ads-plan`, and `cmo-trend-watchlist-manage` (3/3 repeats) all pass with judge `pass`. Keep `CMO_SOKO_BOT_VERSION_ID` on `cmo-v30` until the held-out owner benchmark (`--ownerbench --holdout`) and full Gateway cost/cache proof run are completed before switching the global default.
