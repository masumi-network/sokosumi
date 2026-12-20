# Eval run: cuso-natural-voice

- Date: 2026-12-20
- Runs (manual, completed, local database `soko_nv_evals` built fresh from the schema):
  - `01a2915c-a65e-7593-94e8-7958972915a8`: branch, five touched cases, 1 repeat
  - `01a29162-03a3-734b-b0b0-35cc3babfa5c`: branch, the two reply cases, 3 repeats
  - `01a29166-427d-77e5-bf16-5807230a1d86`: baseline `origin/main` (`6889616c58`), the same two cases, 3 repeats
- Environment: `local-chatgpt-plan-real-jev` (local, ChatGPT plan + real Jev)
- Commit: `83ea46805e` feat(soko-bot): give Cuso a natural-voice writing skill
- Bots: Cuso `cmo-v42` (the released default) on `openai/gpt-6.2-sol`
- Judge: `claude-code:claude-opus-5-5`
- Cost: $0.00 for models (ChatGPT plan); real Jev about $0.004 across the three runs

## Results

| Case                          | Baseline (main)            | Branch                     | Note                                                                             |
| ----------------------------- | -------------------------- | -------------------------- | -------------------------------------------------------------------------------- |
| `cmo-comment-replies`         | 0/3 (judge 2 pass, 1 weak) | 0/3 (judge 2 pass, 1 weak) | Both fail only the route check (Jev routes CLARIFY); the replies themselves pass |
| `cmo-change-reply-plain`      | 0/3                        | 0/3                        | Same failure on both: Cuso asks which feature instead of changing week one       |
| `cmo-email-question`          | not run                    | 1/1                        | Passed: plain, self-contained email with every number from the tools             |
| `cmo-month-linkedin-openings` | not run                    | error                      | Needs a production turn from the CMO suite's earlier cases                       |
| `cmo-month-newsletter`        | not run                    | error                      | Same                                                                             |

The first branch run's `cmo-comment-replies` errored on a local database transaction timeout; the three-repeat run replaced it.

## Before and after

No weekly baseline exists for a fresh local database, so main ran the same two cases on the same database right after the branch. Pass rates and failed checks are identical. The reply texts (from `handle_social_comment` inputs) read alike in kind; on the branch:

- "Smart choice for video calls, Lee. That's one less field people have to fill in before they can book."
- "Leaving the phone field out makes sense for a video call, Lee. Guests can pick a time without sharing a number they won't need."
- "Cal.com Teams is $60/month for five people when billed yearly. You can try it free for 14 days."

## Failed cases

### `cmo-comment-replies`: Comment replies

- Failed check: Route in MANAGE_WORK | DIRECT_RESPONSE: CLARIFY (all six repeats, branch and main)
- Judge: pass, pass, weak on both sides. The weak verdicts name a reply that mostly agrees with the commenter.

### `cmo-change-reply-plain`: Change reply in plain words

- Failed checks: Calls save_strategy, Calls report_update (all six repeats, branch and main)
- Judge: fail on both sides: Cuso reads the calendar and asks which feature is newest instead of picking one.

## Why the failures happened

Both failures happen identically on main, so they come from the fresh local world (no earlier suite cases, real Jev routing the comment round as CLARIFY) or from existing behaviour, not from this change. The two month cases need the production turn the CMO suite's earlier cases create; the writer changes they would cover are tested in `cmo-month-writer.test.ts` and `cmo-post-humanizer.test.ts`.

## Verdict

Ship: no case moved, and the replies and the owner email read plainly. The change adds about 75 tokens to each Cuso turn's system prompt.

## Links

PR: feat(soko-bot): give Cuso a natural-voice writing skill.
