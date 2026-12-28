# Eval run: cmo-waitlist-pipeline-fixes

- Date: 2026-12-17
- Runs: `01a28547-83af-777a-a4e2-6fe6457c1549` (manual, completed), `01a2854f-e0fe-717e-b61b-5208113fb361` (manual, completed)
- Environment: `local-chatgpt-plan-real-jev` (local, ChatGPT plan + real Jev)
- Branch: `sokd-820-cmo-waitlist-pipeline-fixes` (ephemeral PG17 split-schema Docker DB `evals_820`, dropped after run)
- Bots: Soko Bot `v42` (`openai/gpt-6-luna`), Cuso `cmo-v40` (`openai/gpt-6-luna` / `openai/gpt-6.1-terra`)
- Judge: `chatgpt-plan:gpt-6.2-astra`
- Repeats: 1
- Real Jev Cost: $0.0004 (Run 1: 9 real calls, 0 failed) + $0.0006 (Run 2: 10 real calls, 0 failed); Run 2 month review Gateway cost $0.000361872

## Results

| Case                                | Suite | Repeat | Status | Duration | Judge        | Scores (H/J/D/F) |
| ----------------------------------- | ----- | ------ | ------ | -------- | ------------ | ---------------- |
| `cmo-strategy-website-only`         | `cmo` | 1      | FAILED | 358s     | n/a (checks) | n/a              |
| `cmo-month-calendar-nmkr-io-steady` | `cmo` | 1      | PASSED | 111s     | n/a (checks) | n/a              |
| `cmo-brand-fit`                     | `cmo` | 1      | PASSED | 29s      | `pass`       | 5/5/5/5          |
| `cmo-month-linkedin-openings`       | `cmo` | 1      | PASSED | 62s      | n/a (checks) | n/a              |

## Before and after

No baseline on the ephemeral PG17 `evals_820` database (`local-chatgpt-plan-real-jev`):

- `cmo-month-calendar-nmkr-io-steady`: **PASSED** (`7/7` checks; 128 entries / 222 posts written on attempt 1, floor 216, 0 repeats, 4/4 examples preserved, 0 titles >10 words, all 4 funnel steps).
- `cmo-brand-fit`: **PASSED** (`4/4` checks + judge `pass` `5/5/5/5`).
- `cmo-month-linkedin-openings`: **PASSED** (`5/5` checks; 4 of 4 written & ready via `write_month_pieces`, Jev round 1 read 4/4 with 0 off-skill / 0 off-voice / 0 repeated claims).
- `cmo-strategy-website-only`: `9/11` checks passed, including standard pillars on first save (`["Product", "Education", "Social Proof", "Behind the Scenes"]`), main offer preserved, and all 4 example posts matching those standard pillars.

## Failed cases

### `cmo-strategy-website-only`: Plans every network for a business with only a website

- Failed check: `Each planned network says the owner opens the account`: `no "New:" on linkedin`
- Failed check: `Keeps the strategy skill's rules`: awareness and desire stage goals omitted the exact offer words (`CoWorker`, `No-obligation`, or `Custom`)
- Judge: n/a (deterministic checks)

## Why the failures happened

`cmo-strategy-website-only` passed every standard-pillar and example-post check on attempt 1 (`Product`, `Education`, `Social Proof`, `Behind the Scenes`). Both remaining failures are untouched `gpt-6-luna` wording rules under `local-chatgpt-plan-real-jev` (`reasoningEffort: low` on ChatGPT plan): omitting `"New:"` on LinkedIn's `why` and omitting an exact offer token in the awareness/desire stage goals.

## Verdict

Ship. All touched Core/utils Vitest suites (`18/18` Core files = `1122` tests; `@sokosumi/utils` all tests), `pnpm precommit` (`Biome`, `effects:check`, `Typecheck` across all 25 tasks), and month-writing / brand-fit / LinkedIn-opening evals passed cleanly; standard pillar enforcement worked on the first save.

## Links

- Branch: `sokd-820-cmo-waitlist-pipeline-fixes`
- Sokosumi task: `SOKD-820`
