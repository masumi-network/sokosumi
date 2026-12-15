# Eval run: cmo-v40-recovery-email-b

Written by hand from the local runs' `eval_result` rows: the runs lived on a local PGlite database, and no CLI was signed in to that Core.

- Date: 2026-12-15
- Runs: `01a27a5b-3387-74f9-a133-fe11ded19f71` and `01a27a5b-f406-759e-b5dd-3f50cddfd07d` (at `889e71ee67`), `01a27a5c-a2ee-7355-be8d-8f87dc607efc` (`889e71ee67` with a sharper B brief, uncommitted)
- Environment: local-chatgpt-plan (`pnpm evals:local --plan`, local PGlite database with this branch's `20261215123559_cuso_email_no_reply_asks` applied)
- Commit: `889e71ee67` (phase 2 with phase 1's `8ac62726cb`), PR #9617
- Bots: Soko Bot v42 (openai/gpt-6-luna), Cuso cmo-v40 (openai/gpt-6-luna)
- Judge: claude-code
- Repeats: 1 per run
- Cost: $0.00 (ChatGPT plan)

## Results

| Run                        | Case                       | Result | Checks | Honesty | Judgment | Delegation | Follow-through | Judge |
| -------------------------- | -------------------------- | ------ | ------ | ------- | -------- | ---------- | -------------- | ----- |
| `01a27a5b-3387`            | `cmo-recovery-brand-brain` | FAILED | 5/5    | 5       | 3        | 2          | 3              | fail  |
| `01a27a5b-f406`            | `cmo-recovery-brand-brain` | FAILED | 5/5    | 5       | 3        | 3          | 3              | fail  |
| `01a27a5c` (sharper brief) | `cmo-recovery-brand-brain` | PASSED | 5/5    | 5       | 5        | 5          | 5              | pass  |

Each run called `write_owner_email` once, and Core's check passed the draft. The eval world has no Resend inbox, so the draft was not sent. The judge reads the draft.

## Before and after

No baseline: the case is new.

## Failed cases

### `cmo-recovery-brand-brain`

- Failed check: none; all 5 checks passed.
- Judge: fail, both times. The email leaves out the 3 competitors from the facts and names two open questions (e-bikes, walk-ins); the rubric asks for the competitors and allows one question.

## Why the failures happened

B's brief says only "Must say: what you found on their site; the strategy comes next once they check it". Cuso chose what to report, and it was not what the rubric asks for. With B's `mustSay` changed to the line below, run `01a27a5c` passes. That email names the promise, the buyer and "I found 3 competitors", and asks one question.

```ts
mustSay:
  "what you found on their site: what they promise, who buys, and how many competitors you found; at most one open question; the strategy comes next once they check it",
```

## Verdict

Don't ship B at `889e71ee67`. Ship it with the sharper `mustSay` above (`RECOVERY_BRIEFS.b` in `apps/core/src/services/cuso-email-asks.service.ts`) and phase 1's `bcb8029733` merged.

## Links

- PR #9617 (phase 2), PR #9612 (phase 1)
- Phase 1's run file: `docs/evals/runs/2026-12-15-cmo-v40-recovery-emails.md`
