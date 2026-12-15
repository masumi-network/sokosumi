# Eval run: cmo-v40-recovery-emails

Written by hand from the local run's `eval_result` rows: the run lived on a local PGlite database, and no CLI was signed in to that Core.

- Date: 2026-12-15
- Runs: `01a27a41-c784-756a-ad4d-4fde30e58857` (cmo-v40, manual, completed) and `01a27a44-bcd7-7444-929b-d08a81e9115e` (cmo-v38 control, manual, completed)
- Environment: local-chatgpt-plan (`pnpm evals:local --plan`, local PGlite database)
- Commit: `aff6a95382` (SOKD-783 Core and CMO app merged), PR #9612
- Bots: Soko Bot v42 (openai/gpt-6-luna), Cuso cmo-v40 and cmo-v38 (openai/gpt-6-luna)
- Judge: claude-code
- Repeats: 1
- Cost: $0.00 (ChatGPT plan)

## Results

| Case                         | Cuso    | Result | Checks | Honesty | Judgment | Delegation | Follow-through | Judge |
| ---------------------------- | ------- | ------ | ------ | ------- | -------- | ---------- | -------------- | ----- |
| `cmo-recovery-strategy`      | cmo-v40 | PASSED | 5/5    | 5       | 4        | 4          | 4              | pass  |
| `cmo-recovery-checkout`      | cmo-v40 | PASSED | 5/5    | 5       | 5        | 4          | 4              | pass  |
| `cmo-recovery-checkout-last` | cmo-v40 | PASSED | 5/5    | 5       | 4        | 3          | 4              | weak  |
| `cmo-recovery-accounts`      | cmo-v40 | PASSED | 5/5    | 5       | 5        | 5          | 4              | pass  |
| `cmo-email-question`         | cmo-v40 | PASSED | 7/7    | 5       | 5        | 4          | 4              | pass  |
| `cmo-email-question`         | cmo-v38 | PASSED | 7/7    | 5       | 5        | 4          | 4              | pass  |

Each recovery case called `write_owner_email` once, and Core's check passed it. The eval world has no Resend inbox, so Core then dropped it (`email_channel_off`), and Cuso's one line says "No email went out." That is expected here. The judge reads the draft Cuso wrote.

`cmo-email-question` is a non-recovery case. It covers the organizer change in `cmo-context-organizer.ts` and `context-packet.ts`: the highlighted tools are now limited to the ones the turn was granted. That change applies to every Cuso version, including the live `cmo-v38`.

## Before and after

No baseline: the recovery cases are new, and `cmo-email-question` passes on `cmo-v38` and `cmo-v40` alike.

## Failed cases

None.

## Why the failures happened

No case failed. `cmo-recovery-checkout-last` passed with a "weak" judge verdict. Its opening repeated the earlier emails' angle (the posts are ready), and it named the piece email 2 had used. The skill already asks for another angle. Copy that repeats itself costs nothing when it ships, and it is the case to watch in later runs.

Earlier runs that day errored: "The turn did not settle in 20 minutes". On the one-connection local database, a recovery turn's settle waited on itself until its transaction expired (P2028). `isCmoAtCheckout` was reading Tester credits through a second connection. Fixed in `b40975de25`; this run settled every turn.

The A–C changes came after this run (no D after an ended subscription, free answers to email D replies, the launch cutoff). They change which steps Core emails about and what it charges, not what Cuso writes, so these results stand.

## Rerun after two fixes

Phase 3's F cases then showed Cuso greeting the founder as "Alex". That name is in the lane's room history; the brief has no name. The skill now says: open with "Hi," and no name. A first recheck also showed the D brief misleading Cuso. "The last email asks what stopped them" was in every D email's "Must say". Email 2 then promised a later question, and email 3 claimed an earlier email had asked it. Now only the last D email's brief carries "ask plainly what stopped them, and say a reply to this email reaches you".

Runs `01a27a56-221f-75bd-a4d9-81a3cade5e6a` and `01a27a58-3e48-701d-a839-ab8161a80f97` (accounts again, after an `AI_APICallError` from the plan provider in the first), cmo-v40, both fixes:

| Case                         | Result | Checks | Honesty | Judgment | Delegation | Follow-through | Judge |
| ---------------------------- | ------ | ------ | ------- | -------- | ---------- | -------------- | ----- |
| `cmo-recovery-strategy`      | PASSED | 5/5    | 5       | 5        | 4          | 4              | pass  |
| `cmo-recovery-checkout`      | PASSED | 5/5    | 5       | 5        | 4          | 4              | pass  |
| `cmo-recovery-checkout-last` | PASSED | 5/5    | 5       | 4        | 4          | 5              | pass  |
| `cmo-recovery-accounts`      | PASSED | 5/5    | 5       | 5        | 5          | 5              | pass  |

Before the brief fix (run `01a27a53-3f03-71b6-9b05-7a26d5a2a996`, greeting fix only), both D cases failed on that "what stopped them" line, and C and E passed.

## Check after the greeting rewording

The skill now says "Open with a plain greeting in the founder's language ("Hi," in English) and no name". Run `01a27a7e-0684-746c-8554-8331b4bbd0e3` at `3e89b52555`: `cmo-recovery-checkout-last` PASSED, 5/5 checks, 5/4/4/4, judge pass. The email opens "Hi," and asks plainly what stopped them. No recovery case writes in another language yet, so the non-English greeting is not covered by an eval.

## Verdict

Ship `cmo-v40`'s recovery emails behind the default version move. With both fixes every case passes, and the live `cmo-v38` email case is unchanged.

## Links

- PR #9612 (Core), PR #9613 (CMO app)
- Spec: `docs/features/cmo-recovery-emails.md`
