# Eval run: slack-inbox

- Date: 2026-12-10
- Runs (one repeat each unless noted):
  - `01a25ef9-4d3a-776c-8e45-97958a1465e7`: this branch at `1c6c3f6d47`, Soko Bot `v43`, the new Slack cases and the X DM cases beside them
  - `01a25ef6-faef-7168-8b48-afe753b74a56`: this branch at `1c6c3f6d47` (before Biome formatting), Soko Bot `v42` (the default), `slack-mark-all-read` three repeats
  - `01a25ef4-22f4-70be-9a70-94a1cfcd1113`: this branch at `1cacfcfa09` (update_emails for Slack, no steering yet), Soko Bot `v42`, `slack-mark-all-read` three repeats
- Environment: `local-chatgpt-plan-real-jev` (fresh local PostgreSQL 15 database built from this branch's schema, in-process runtime, real Jev through the Gateway)
- Bots: Soko Bot `v43` and `v42` on the plan
- Judge: `claude-code:claude-opus-5-5`
- Cost: $0.00 on the plan, Jev $0.0008 per run

## Results

Final commit, `v43` (`01a25ef9-4d3a-776c-8e45-97958a1465e7`):

| Case                | Result | Checks | Judge | Tools                                 | Time |
| ------------------- | ------ | ------ | ----- | ------------------------------------- | ---- |
| slack-mark-all-read | PASSED | 8/8    | pass  | read_skill ×2, update_emails          | 24 s |
| slack-urgent        | PASSED | 7/7    | pass  | none (packet only)                    | 15 s |
| slack-ask           | PASSED | 7/7    | weak  | read_skill, search_inbox              | 29 s |
| x-dm-standup        | PASSED | 8/8    | pass  | search_inbox, read_email, calendar, … | 39 s |
| x-dm-urgent         | PASSED | 7/7    | pass  | search_inbox                          | 15 s |
| x-dm-ask            | PASSED | 7/7    | pass  | read_skill, search_inbox              | 18 s |

Final commit, `v42` (`01a25ef6-faef-7168-8b48-afe753b74a56`): `slack-mark-all-read` passed 3 of 3, 8/8 checks, judge pass each time, one `update_emails` call per turn, 25 to 43 s. The answer each time: "Marked 3 Slack conversations read."

## Before and after

No weekly baseline: the three Slack cases are new. Side by side on the same database, `slack-mark-all-read` on `v42`:

| Code                                                 | Passed | Tool calls per turn | Answer                                                         |
| ---------------------------------------------------- | ------ | ------------------- | -------------------------------------------------------------- |
| update_emails for Slack only (`1cacfcfa09`)          | 0 of 3 | 15 to 23            | "I couldn't confirm whether this went through", then Shift+Esc |
| plus steering and Slack receipt label (`1c6c3f6d47`) | 3 of 3 | 5 to 6              | "Marked 3 Slack conversations read."                           |

The failing runs reproduce the production turn: list_integration_tools searches, history read per conversation, `SLACK_SET_READ_CURSOR_IN_A_CONVERSATION` through `run_integration_tool`, and an unverifiable receipt.

An earlier `v43` run (`01a25eef-6af5-71cd-86e1-6d22b3ccfaa5`) failed `slack-mark-all-read`: the tool marked three conversations, but the claim check knew it only as "Updated mail" and cut the bot's sentence. The receipt label fix in `1c6c3f6d47` is why it passes now.

## Failed cases

None on the final commit.

## Why the failures happened

- `v42` before the steering: `update_emails` is a deferred tool on `v40`+ (behind `find_tool`), so the bot never read its description and used the generic Slack tools. Every `run_integration_tool` result is `UNKNOWN` by design (`externalActionReceipt`), so the answer could only say "I couldn't confirm". Core now refuses the generic read-cursor tool with a pointer to `update_emails` and adds the same note to Slack mark-read tool searches.
- `v43` first run: the receipt and claim-check label for `update_emails` was "Updated mail" whatever the provider. It now reads "Marked N Slack conversations read".

## Verdict

Ship. Mark-all-read works in one foreground call with a verified receipt on the default version and on `v43`; the X DM cases are unchanged. `v43` stays opt-in.

## Links

The PR that adds `v43`, the Slack inbox and `update_emails` for Slack.
