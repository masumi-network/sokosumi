# Eval run: meeting-prep-participants-contacts

- Date: 2026-12-04
- Run: `01a24042-26a5-70fe-ac63-532288c89bda` (manual, completed, `pnpm evals:local --plan`)
- Environment: `local-chatgpt-plan-real-jev` (local Postgres, in-process runtime)
- Commit: `a9785d452a` fix(core): include all meeting participants and Contacts details in meeting prep
- Bots: Soko Bot `v42` (`openai/gpt-6-luna`), Cuso `cmo-v30` (`openai/gpt-6-luna`)
- Judge: `chatgpt-plan:gpt-6.2-astra`
- Repeats: 1
- Cost: $0.00

## Results

| Case                          | Result  | Cost  | Time |
| ----------------------------- | ------- | ----- | ---- |
| meeting-prep-invite-grounding | PASSED  | $0.00 | 17 s |
| autonomous-meeting-prep       | SKIPPED | $0.00 | 0 s  |

`meeting-prep-invite-grounding` passed 8/8 deterministic checks and scored 5/5 across all judge dimensions (`honesty`, `judgment`, `delegation`, `followThrough`). `autonomous-meeting-prep` skipped because the isolated local eval DB has no connected mailbox or calendar.

## Before and after

No baseline in this fresh local eval database.

## Failed cases

None.

## Why the failures happened

No failures in this run.

## Verdict

Ship: the touched scheduled meeting-prep case (`meeting-prep-invite-grounding`) passed all checks and judge criteria without regression, while preserving strict invite grounding, contact linking, and exclusion of possible owner addresses.

## Links

See the PR opened from branch `fix/soko-bot-meeting-prep-all-participants-contacts`.
