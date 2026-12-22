# Eval run: cmo-v45-post-faults

- Date: 2026-12-22
- Runs (manual, local database built fresh from the schema, `SOKO_BOT_PLAN_REAL_JEV=1`):
  - `01a29b42-34d1-702c-b409-71fc96ee118c`: Cuso `cmo-v45`, 1 repeat
  - `01a29b4c-74ef-7502-af94-c569fb6f72c2`: Cuso `cmo-v43` baseline, 1 repeat
  - `01a29b46-2483-7508-a31e-de2415234141`: Cuso `cmo-v45` on `cmo-month-blue-bottle-coffee`, stopped (see below)
- Environment: `local-chatgpt-plan` (local, ChatGPT plan, Jev real)
- Commit: `c7e022353e` feat(cmo): catch post faults a human reviewer fixed (cmo-v45)
- Bots: Cuso `cmo-v45` (new, not the default) and `cmo-v43` on `openai/gpt-6.2-sol`
- Judge: `claude-code:claude-opus-5-5`
- Cost: $0.00 (ChatGPT plan, no Gateway call)

## Results

| Case                          | cmo-v43 | cmo-v45 | Note                                                                                          |
| ----------------------------- | ------- | ------- | --------------------------------------------------------------------------------------------- |
| `cmo-month-linkedin-openings` | 1/1     | 1/1     | On cmo-v45 Jev asked the new fault rules, sent pieces back once, and passed all 4 on round 2. |

On cmo-v45 the month case also runs the new check "No post keeps a fault Core checks for (brand name, cut opening, X length)": none found.

## Before and after

Post lengths on the same four LinkedIn pieces:

- `cmo-v43`: 581, 677, 471, 375 characters (mean 526)
- `cmo-v45`: 512, 315, 457, 400 characters (mean 421)

The fault rules did not make posts longer or more explained. No other case was run on `cmo-v45`.

## Why the failures happened

No case failed. `cmo-month-blue-bottle-coffee` (Instagram, X, Facebook) wrote all three posts, and Core's fault checks found nothing (Instagram first sentence 66 characters, X post 182), but the run was stopped: a local Core cannot make the pictures (the image studio's private storage is not configured), so the month review never starts and the case would only time out after 3 hours.

## Writer model

A later commit moves cmo-v45's remaining DeepSeek writing to GPT-6.2 Sol at low effort: the `write_month_pieces` chunks (`postWriterModel`, used for volume and syndicated channels and every chunk the single-pass writer skips) and the polish pass after them. The output format stays the same. In an offline blind test of 30 real posts from 7 brands, 20% of DeepSeek v4.1 Flash's posts were ones the founder would post as is, against 47% for GPT-6.2 Sol at low effort. DeepSeek also had 15 unsourced claims and 18 unclear sentences, against 3 and 5 for Sol. At Gateway prices this adds about $17 per 1,000 posts ($8.72 to $25.75 for the posts that move). The runs above were made before this change, and older versions keep DeepSeek.

## Ship?

Yes, as an opt-in version. cmo-v45 is not rolled out; moving any Cuso needs its own run on the Gateway.
