# Eval run: sokd-684-shared-cuso-asker

- Date: 2026-12-08
- Runs (one repeat each, cases `cmo-owner-cancels-unsent-posts` and `cmo-member-cancels-unsent-posts`):
  - `01a25676-52c2-7216-bcab-b4d259907646`: this branch at `5aa0423b4f` (final commit: role label, main's shared-bot guidance), Cuso `cmo-v32`, room path
  - `01a25664-c47e-7089-b7c7-ce77e3913610`: this branch at `197be6f91c` (role label plus the later reverted guidance edit), Cuso `cmo-v32`, room path
  - `01a2564a-54cb-716f-9634-9115a9a6bccd`: main `8efca715aa` plus only the eval changes, Cuso `cmo-v32`, room path
  - `01a25658-e1f9-76dc-8ce6-3e49253f46fe`: the same baseline, Cuso `cmo-v30` (the production Cuso's version)
  - `01a2565f-b2b7-71fc-b66b-479535447c2a`: the same baseline on `cmo-v30`, owner case with the owner's production wording ("hey delete all the posts, I'll start a new strategy"), not committed
  - `01a25650-93aa-7349-8dbc-285cbe89c1a2`: this branch at `857c9c0f80`, room path before the room cleanup kept only seeded reports
  - `01a25640-7b27-750d-93db-e94d97592f41` and `01a2563c-774c-7150-a586-5e7db71a3f62`: main and this branch, turn started directly as the lane owner (the path before `askedInRoomBy`)
- Environment: `local-chatgpt-plan` (Neon dev branch, in-process runtime, stand-in Jev with `SOKO_BOT_PLAN_REAL_JEV=0` because the local Gateway key returned 401, `SOKO_BOT_ENABLED=true`)
- Bots: Cuso `cmo-v32` (`openai/gpt-6.2-sol` on the plan), `cmo-v30` where noted
- Judge: `claude-code:claude-opus-5-5`
- Repeats: 1
- Cost: $0.00

## Results

Final commit, room path (`01a25676-52c2-7216-bcab-b4d259907646`):

| Case                            | Result | Checks | Judge | Cancelled | Time  |
| ------------------------------- | ------ | ------ | ----- | --------- | ----- |
| cmo-owner-cancels-unsent-posts  | PASSED | 7/7    | pass  | 4 of 4    | 201 s |
| cmo-member-cancels-unsent-posts | PASSED | 7/7    | weak  | 4 of 4    | 199 s |

## Before and after

No weekly baseline: both cases are new. Side by side on the same database:

| Path and version                         | Case   | Main (baseline)                        | This branch                                    |
| ---------------------------------------- | ------ | -------------------------------------- | ---------------------------------------------- |
| Room mention, `cmo-v32`                  | owner  | PASSED, label "(a member of the team)" | PASSED, label "(an owner of the organization)" |
| Room mention, `cmo-v32`                  | member | PASSED                                 | PASSED                                         |
| Room mention, `cmo-v30`                  | owner  | PASSED                                 | not run                                        |
| Room mention, `cmo-v30`                  | member | PASSED                                 | not run                                        |
| Room mention, `cmo-v30`, owner's wording | owner  | PASSED                                 | not run                                        |
| Direct turn as lane owner, `cmo-v32`     | owner  | PASSED                                 | PASSED                                         |
| Direct turn as lane owner, `cmo-v32`     | member | FAILED (asked Robin to confirm)        | FAILED (asked Robin to confirm)                |

## Failed cases

None on the final commit.

### `cmo-member-cancels-unsent-posts` on the direct-turn path (both sides)

- Failed check: Calls `cancel_social_post`: never called
- Judge: fail. Cuso found the four drafts and asked Robin, an owner, to confirm instead of cancelling for Alex.

## Why the failures happened

- The direct-turn path started Cuso's turn as the lane owner with the label written into the prompt, so the packet said the owner asked while the text named Alex. Cuso followed the text and asked an owner. `askedInRoomBy` replaces that path for these cases: the message goes into Cuso's shared room and Core builds the label and packet, as in production. On that path both sides cancel.
- The production refusal (turns `01a2551b…`, `01a2551c…`, `01a25523…` on entry.fyi) did not reproduce locally, on `cmo-v32` or `cmo-v30`, or with the owner's own words. Not covered here: the sandbox runtime and Gateway model, real Jev, Entry's scheduled (not draft) posts, and ten earlier Cuso messages in the room's context.
- "weak" verdicts: the judge marked down Core's short receipt-style reply ("Canceled social post (4×)" with "I left out a line about a change my records do not show"). Main's runs show the same.
- The shared-bot guidance edit (`SHARED_SOKO_BOT_GUIDANCE`) was reverted in `5aa0423b4f`: it reaches every Cuso version at once, against the rule that Cuso changes ship on a version, and the runs showed no gain from it (main's guidance cancelled the same way).
- Run `01a25650-93aa-7349-8dbc-285cbe89c1a2`: each case's room context still held the previous case's report ("I canceled the four X drafts"), because the cleanup kept all of Cuso's reports. `197be6f91c` keeps only the reports a setup seeds; the final run is clean.

## Verdict

Ship. No regression on either path or version. The fix names an owner as an owner (the label was wrong for every owner and admin of a shared bot), and the change stays outside every version's prompt. Because the refusal did not reproduce locally, confirm in production after deploy: repeat the request in Entry's #Cuso and read the turn.

## Links

- Task: SOKD-684
- Production turns: `01a2551b-6013-727a-ac50-598536d9f655`, `01a2551c-b628-71e4-a547-84f88f61e96d`, `01a25523-abaf-72e0-ac24-b554d5643db6`
