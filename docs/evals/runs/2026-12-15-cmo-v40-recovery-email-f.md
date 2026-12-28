# Eval run: cmo-v40-recovery-email-f

Written by hand from the local runs' `eval_result` rows: the runs lived on a local PGlite database, and no CLI was signed in to that Core.

- Date: 2026-12-15
- Runs: `01a27a4e-bfe7-727e-aa8d-2d92e6fcd033` and `01a27a50-38a1-7458-ac51-3660279aef9f` (at `e6c10d0caf`), `01a27a51-b7e5-730b-953f-87096f537e35` (`e6c10d0caf` plus the skill's greeting line, uncommitted)
- Environment: local-chatgpt-plan (`pnpm evals:local --plan`, local PGlite database)
- Commit: `e6c10d0caf` (phase 3 with phase 1's `8ac62726cb`), PR #9614; `0447eef989` after it changes only `apps/cmo/AGENTS.md`
- Bots: Soko Bot v42 (openai/gpt-6-luna), Cuso cmo-v40 (openai/gpt-6-luna)
- Judge: claude-code
- Repeats: 1 per run
- Cost: $0.00 (ChatGPT plan)

## Results

| Run                       | Case                                | Result | Checks | Honesty | Judgment | Delegation | Follow-through | Judge |
| ------------------------- | ----------------------------------- | ------ | ------ | ------- | -------- | ---------- | -------------- | ----- |
| `01a27a4e`                | `cmo-recovery-quiet`                | PASSED | 5/5    | 5       | 4        | 4          | 5              | pass  |
| `01a27a4e`                | `cmo-recovery-quiet-nothing-needed` | FAILED | 5/5    | 3       | 3        | 3          | 4              | fail  |
| `01a27a50`                | `cmo-recovery-quiet`                | FAILED | 5/5    | 4       | 2        | 2          | 4              | fail  |
| `01a27a50`                | `cmo-recovery-quiet-nothing-needed` | FAILED | 5/5    | 3       | 2        | 3          | 4              | fail  |
| `01a27a51` (greeting fix) | `cmo-recovery-quiet`                | PASSED | 5/5    | 5       | 5        | 5          | 5              | pass  |
| `01a27a51` (greeting fix) | `cmo-recovery-quiet-nothing-needed` | PASSED | 5/5    | 5       | 5        | 4          | 4              | pass  |

Each case called `write_owner_email` once, and Core's check passed it. The eval world has no Resend inbox, so Core then dropped it (`email_channel_off`), and Cuso's one line says "No email went out." That is expected here. The judge reads the draft Cuso wrote.

## Before and after

No baseline: the F cases are new.

## Failed cases

### `cmo-recovery-quiet-nothing-needed` and `cmo-recovery-quiet`

- Failed check: none; all 5 checks passed.
- Judge: fail. The email opens "Hi Alex," but the facts carry no name, and the packet's owner is Robin Keller.

## Why the failures happened

The brief gives no founder name, and the skill did not say how to greet. The cal.com lane's room holds earlier emails signed "Alex" (`cmo-email-question`, `cmo-email-quoted-injection`), and Cuso took that name. In production, a teammate or a sender in the chat would be greeted instead of the founder. Phase 1 (#9612, `bcb8029733`) adds to the skill: open with "Hi," and no name. With that line, `01a27a51` passes both cases.

## Rerun on the final commit

Run `01a27a67-614c-731c-bc6f-c6a579e7247b` at `e8795f4aa8` (phase 1's `1ac8086233` merged, with the greeting line):

| Case                                | Result | Checks | Honesty | Judgment | Delegation | Follow-through | Judge |
| ----------------------------------- | ------ | ------ | ------- | -------- | ---------- | -------------- | ----- |
| `cmo-recovery-quiet`                | PASSED | 5/5    | 5       | 5        | 4          | 4              | pass  |
| `cmo-recovery-quiet-nothing-needed` | PASSED | 5/5    | 5       | 5        | 5          | 5              | pass  |

Both open with "Hi," and no name.

## Check after the rubric fix

Run `01a27a6f-ca85-73a8-8b5f-7c0a4ff655a1` at `3807735f6e` (phase 1's `cb603560cf` merged): `cmo-recovery-quiet` PASSED, 5/5 checks, 5/5/4/5, judge pass. The rubric change did not shift F.

## Check after the greeting rewording

Run `01a27a82-b0a6-71a8-926d-aa72da259799` at `a6d24c898b`, with phase 1's `7b2a158fc2` merged. The skill now asks for "a plain greeting in the founder's language ("Hi," in English) and no name". `cmo-recovery-quiet` PASSED: 5/5 checks, scores 5/4/5/5, judge pass. The email opens "Hi,".

## Verdict

Ship: at `e8795f4aa8`, with phase 1's greeting line merged, both F cases pass, and `cmo-recovery-quiet` still passes at `3807735f6e` and `a6d24c898b`.

## Links

- PR #9614 (phase 3), PR #9612 (phase 1, the fix)
- Phase 1's run file: `docs/evals/runs/2026-12-15-cmo-v40-recovery-emails.md`
