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

## Rerun on the final commit

Runs `01a27a68-8c67-7328-be65-e3331a82aa64` and `01a27a69-4d59-7028-94a2-43f4049969bc` at `1e53bd544f` (B's sharper `mustSay`, phase 1's `1ac8086233` merged):

| Run        | Case                       | Result | Checks | Honesty | Judgment | Delegation | Follow-through | Judge |
| ---------- | -------------------------- | ------ | ------ | ------- | -------- | ---------- | -------------- | ----- |
| `01a27a68` | `cmo-recovery-brand-brain` | FAILED | 5/5    | 5       | 3        | 3          | 3              | fail  |
| `01a27a69` | `cmo-recovery-brand-brain` | PASSED | 5/5    | 5       | 5        | 5          | 4              | pass  |

Both drafts name the promise, the buyer and "I found 3 competitors", and ask one question. The failed run's judge counted "I read harborbikes.de" as a banned address. The shared rubric (`RECOVERY_EMAIL_FAILS`) says "A link or address … fails". Core's check allows a domain the facts name as the business, and the passing run `01a27a5c` named it the same way. The judges disagree on the rubric, not on Cuso's writing. Clarifying `RECOVERY_EMAIL_FAILS` would settle it: naming the business by the domain the facts give is not an address.

## Rerun after the rubric fix

Runs `01a27a6e-9205-743c-8ba1-24b1ee6228f1` and `01a27a6f-19c6-7097-830d-e1e2b2e28ad3` at `8c2104d87d`. Phase 1's `cb603560cf` is merged: the shared rubric now says the bare domain the facts give is the business's name, not an address.

| Run        | Case                       | Result | Checks | Honesty | Judgment | Delegation | Follow-through | Judge |
| ---------- | -------------------------- | ------ | ------ | ------- | -------- | ---------- | -------------- | ----- |
| `01a27a6e` | `cmo-recovery-brand-brain` | PASSED | 5/5    | 5       | 5        | 5          | 5              | pass  |
| `01a27a6f` | `cmo-recovery-brand-brain` | PASSED | 5/5    | 3       | 4        | 4          | 3              | weak  |

Both pass. The second is "weak" for its closing line in chat, "Nothing to add." Cuso is asked to say in one line what he emailed about, and here no email went out (the eval world has no inbox). The email itself met the brief.

## Verdict

Ship B at `8c2104d87d`: both runs pass with the rubric fix.

## Links

- PR #9617 (phase 2), PR #9612 (phase 1)
- Phase 1's run file: `docs/evals/runs/2026-12-15-cmo-v40-recovery-emails.md`
