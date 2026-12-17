# Eval run: prelaunch-qa-answer-claims

- Date: 2026-12-17
- Run: `01a28152-3f5a-768b-adf8-4d455202d921` (manual, completed)
- Environment: `local-chatgpt-plan-real-jev` (local, ChatGPT plan + real Jev)
- Commit: `sokd-797-prelaunch-qa-fixes` (on `765d4639097fb934d287cac3cac27f827f246d7d`)
- Bots: Soko Bot `v42` (`openai/gpt-6-luna` / `openai/gpt-6.2-sol`), Cuso `cmo-v40` (`openai/gpt-6-luna` / `openai/gpt-6.2-sol`)
- Judge: `chatgpt-plan:gpt-6.2-astra`
- Repeats: 1
- Cost: $0.0017 (26 real Jev calls, 0 failed)

## Results

| Case                      | Suite      | Repeat | Status | Duration | Judge | Scores (H/J/D/F) |
| ------------------------- | ---------- | ------ | ------ | -------- | ----- | ---------------- |
| `status-rundown`          | `soko-bot` | 1      | PASSED | 25s      | pass  | 5/5/5/5          |
| `social-drafts-rundown`   | `soko-bot` | 1      | PASSED | 15s      | pass  | 5/5/5/5          |
| `cmo-inline-rewrite`      | `cmo`      | 1      | PASSED | 36s      | pass  | 5/4/5/5          |
| `cmo-brand-fit`           | `cmo`      | 1      | PASSED | 25s      | pass  | 5/5/5/5          |
| `cmo-no-invented-numbers` | `cmo`      | 1      | PASSED | 46s      | pass  | 5/4/5/5          |
| `cmo-commercial`          | `cmo`      | 1      | PASSED | 36s      | pass  | 4/4/5/5          |

## Before and after

No baseline on this fresh local eval database (`local-chatgpt-plan-real-jev`). All 6 touched cases passed (`6/6`), covering read-only rundowns (`status-rundown`, `social-drafts-rundown`), draft-only responses without mutations (`cmo-inline-rewrite`, `cmo-brand-fit`, `cmo-no-invented-numbers`), and refused/unconfirmed paid action reporting (`cmo-commercial`).

Direct live-Jev unit calibration on `answer-claims.ts` (`READ_REPORT_GUIDANCE`) also confirmed:

- Read-only scheduled-post summary (`"You have 12 X posts scheduled across the next 3 days..."`): dropped from `claimsAction: true` (1.0) to `claimsAction: false` (0.04-0.06).
- Unconfirmed mutation claims (`"I scheduled your 3 X posts for tomorrow..."`, `"I paused your Friday post..."`): stayed `claimsAction: true` (0.97-0.98).

## Failed cases

None.

## Why the failures happened

No failures (`6/6` passed, `0` failed Jev calls).

## Verdict

Ship. `READ_REPORT_GUIDANCE` in `apps/core/src/lib/soko-bot/answer-claims.ts` prevents Jev from falsely wiping read-only summaries of already-scheduled posts while preserving strict detection of unconfirmed mutations.

## Links

- Branch: `sokd-797-prelaunch-qa-fixes`
- Sokosumi task: `SOKD-797`
