# Eval run: cmo-month-post-quality

- Date: 2026-12-06
- Runs:
  - `01a24f17-0b33-707b-aa1c-a9c7874dafb8`: `cmo-v31` on `cmo-month-calendar-nmkr-io-steady` (real Jev: 2 calls, 0 failed, $0.0001)
  - `01a24f1a-98e0-752c-945b-50e2ca0c9573`: `cmo-v31` lane warm-up (`cmo-trend-watchlist-manage`, real Jev: 6 calls, 0 failed, $0.0003)
  - `01a24f1b-6915-7252-ba72-0db0f74a1e26`: `cmo-v31` r1 on `cmo-month-linkedin-openings` (real Jev: 21 calls, 0 failed, $0.0019)
  - `01a24f1f-6948-776d-929f-ec75799ef023`: `cmo-v31` repeat check on `cmo-month-linkedin-openings` (real Jev: 23 calls, 0 failed, $0.0019)
- Environment: `local-chatgpt-plan-real-jev` (ephemeral local Postgres 16 container, in-process runtime, `SOKO_BOT_PLAN_REAL_JEV=1`, `SOKO_BOT_JUDGE_RUNNER=chatgpt-plan`)
- Bots: Cuso `cmo-v31`
- Judge: `chatgpt-plan`
- Total real Jev spend: $0.0042 (zero chat/judge Gateway spend)

## Results

### Touched month calendar & writer cases (`cmo-v31`)

| Case                              | Run                                    | Result | Checks | Time  | Notes                                                                                          |
| --------------------------------- | -------------------------------------- | ------ | ------ | ----- | ---------------------------------------------------------------------------------------------- |
| cmo-month-calendar-nmkr-io-steady | `01a24f17-0b33-707b-aa1c-a9c7874dafb8` | PASSED | 7/7    | 110 s | attempt 1, 361 posts (floor 356), 0 repeats across 211 entries, 4/4 examples kept              |
| cmo-trend-watchlist-manage        | `01a24f1a-98e0-752c-945b-50e2ca0c9573` | PASSED | all    | 37 s  | lane 1 warm-up turn (`DELEGATE_TASK`, 0.99 confidence)                                         |
| cmo-month-linkedin-openings (r1)  | `01a24f1b-6915-7252-ba72-0db0f74a1e26` | FAILED | 4/5    | 213 s | 4/4 written (`soundsLikeBrand: true`), 3/4 openings passed; 1/4 failed pre-existing hook check |
| cmo-month-linkedin-openings (r2)  | `01a24f1f-6948-776d-929f-ec75799ef023` | FAILED | 4/5    | 202 s | 4/4 written (`soundsLikeBrand: true`), 3/4 openings passed; same 1/4 pre-existing hook check   |

### Output audit on `cmo-month-calendar-nmkr-io-steady` (363 generated rows in `social_post`)

| Failure pattern guarded against                       | Count across 363 posts |
| ----------------------------------------------------- | ---------------------- |
| Upcoming month spam (`January`)                       | 0                      |
| Unsupported chain (`Ethereum` / `Otherdeed`)          | 0                      |
| Orphan `"Source below."` without `firstComment`       | 0                      |
| Literal UI click-path (`Get Started on our homepage`) | 0                      |

## Why the failures happened

- `cmo-month-linkedin-openings`: pre-existing hook-quality failure documented in `docs/evals/runs/2026-11-25-cmo-v23-default.md` ("Fails the same on v21 and v22"). In both runs, 3 of 4 LinkedIn posts passed the hook check (`$12 per user per month`, `Mintlify halved...`, `Pennie improved...`) and all 4/4 passed `soundsLikeBrand: true` with clean, non-duplicated offer CTAs (`Start a 14-day Teams trial from the link in the first comment...`). Only the `Five settings admins change first` piece failed Jev's opening hook rule on `"We give admins 14 days to try Cal.com Teams..."` / `"Our Cal.com Teams trial gives admins 14 days..."`. (Note: fresh lanes without a prior turn also return `"Cuso has no turn to start production from"` when run before any chat/strategy case on that lane.)

## Verdict

Ready to ship. `cmo-month-calendar-nmkr-io-steady` passed 7/7 checks on attempt 1 with zero occurrences of stale Ethereum references, upcoming-month stamping, orphan `"Source below."` text, or UI click-path narration across all 363 generated NMKR posts, and `cmo-month-linkedin-openings` showed zero regressions vs. `cmo-v21` through `cmo-v23` while producing cleaner, non-duplicated offer CTAs and 4/4 brand-voice passes.
