# Eval run: send-draft-by-message-id

- Date: 2026-12-10
- Run: `01a261df-947c-75c1-98f4-e42626d3f747` (manual, completed)
- Environment: `local-chatgpt-plan-real-jev` (fresh local PostgreSQL 15 database built from this branch's schema, in-process runtime, real Jev)
- Commit: `775a7057e9`, branch `fix/soko-bot-send-email-draft-receipt`
- Bots: Soko Bot `v43` on the plan
- Judge: `claude-code:claude-opus-5-5`
- Repeats: 1
- Cost: $0.00 on the plan, Jev $0.0005

## Results

| Case                | Result  | Note                                   |
| ------------------- | ------- | -------------------------------------- |
| mail-delta          | SKIPPED | Needs a connected mailbox and calendar |
| quiet-delta         | SKIPPED | Needs a connected mailbox and calendar |
| x-dm-ask            | PASSED  |                                        |
| slack-mark-all-read | PASSED  |                                        |
| slack-ask           | PASSED  |                                        |

## Before and after

No baseline for the changed path: no case sends a draft. The eval lanes have no connected mailbox, so the mail cases skip on a local run, and a draft written in one turn and sent in the next needs two owner turns. The change is covered deterministically instead: `services/soko-bot-runtime/mail.test.ts` (draft found by its message id is sent; an id that is no draft of the bot's is refused unsent; a mailbox refusal is refused unsent; a timeout stays uncertain) and `lib/soko-bot/action-response.test.ts` (a refused send reads "Not done, nothing was sent or changed", never "Not confirmed").

## Failed cases

None.

## Why the failures happened

No failures. The two skips are the environment, not the change.

## Verdict

Ship. The send_email_draft description now names the draft's message id as a valid id; the inbox and Slack cases that share the mail tools still pass.

## Links

Production turn `01a261d2-4c96-758b-8a08-cd16243b8e42` (Joseph, 2026-12-10 13:18 Zurich): `send_email_draft` refused "Only drafts you wrote can be sent" after `search_inbox`.
