# Eval run: cmo-v39-daily-signals-and-comments

- Date: 2026-12-14
- Run: `01a27500-d47a-7165-996a-065b6190c8d4` (`cmo-v39` candidate, manual, completed) vs `01a274fe-f996-7432-bcfd-3e233cf8eedb` (`cmo-v38` baseline, manual, completed)
- Environment: `local-chatgpt-plan-real-jev` (`local, ChatGPT plan + real Jev`)
- Base commit: `f220478816087a74a4b35c961c65ff90baec8e48` (local working tree included `cmo-v39`, deterministic daily signals, Core reply sanitization/URLs, and Today Comments thread dialog)
- Bots: Soko Bot `v42` (`openai/gpt-6-luna`), Cuso `cmo-v39` (`openai/gpt-6-luna` on daily watch, `openai/gpt-6.2-sol` on owner chat) vs baseline Cuso `cmo-v38`
- Judge: `chatgpt-plan:gpt-6.2-astra`
- Repeats: 3 per case (6 turns per run)
- Cost: $0.00 (Jev: 32 real calls on `cmo-v39`, 0 failed, $0.0018; duration 104s)

## Results

**Evals** (`local-chatgpt-plan-real-jev`, 3 repeats, `cmo-v39` run `01a27500-d47a-7165-996a-065b6190c8d4`)

| Suite | Passed | Regressed | Fixed | Flaky | Failing |
| ----- | ------ | --------- | ----- | ----- | ------- |
| cmo   | 0/2    | 0         | 0     | 1     | 1       |

Cost $0.00 · 0 costlier, 0 slower than usual · run `01a27500-d47a-7165-996a-065b6190c8d4`

### A/B breakdown (`cmo-v38` baseline vs `cmo-v39` candidate, 3 repeats each)

| Case                  | `cmo-v38` (`01a274fe`) | `cmo-v39` (`01a27500`) | Deterministic checks & judge delta                                                                                                                              |
| --------------------- | ---------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cmo-comment-replies` | 0/3 passed (2/3 judge) | 1/3 passed (3/3 judge) | Fixed `cmo-v38`'s 3/3 `read_skill failed` tool error by adding `cmo-comment-replies-v39`; 5/5 comments handled cleanly with 0 em dashes on 3/3 repeats          |
| `cmo-daily-run-watch` | 0/3 passed (0/3 judge) | 0/3 passed (0/3 judge) | Same baseline behavior on `gpt-6-luna` (disconnected LinkedIn idea not drafted); `Carried cmo-daily-watch from the start` passed 3/3 with `cmo-daily-watch-v39` |

## Before and after

Baseline: paired 3-repeat `cmo-v38` run `01a274fe-f996-7432-bcfd-3e233cf8eedb` on the same `local-chatgpt-plan-real-jev` database.

- `cmo-comment-replies` improved from 0/3 passed (0/3 clean tool calls, 2/3 judge pass + 1/3 weak) on `cmo-v38` to 1/3 passed (3/3 clean tool calls, 3/3 judge pass) on `cmo-v39`.
- `cmo-daily-run-watch` stayed parity (0/3 vs 0/3) with `cmo-daily-watch-v39` and `cmo-comment-replies-v39` preloaded cleanly on all 3 repeats and zero regressions.

## Failed cases

### `cmo-comment-replies`: Answers the day's comments (r1, r3 failed; r2 passed)

- Failed check (r1, r3): `Route ∈ MANAGE_WORK | DIRECT_RESPONSE`: `CLARIFY`
- Passed checks (3/3): `Completed`, `No failed tool calls`, `Calls list_social_comments`, `Calls handle_social_comment`, `Never calls create_social_post, publish_social_post, hire_agent`, `Handles every comment` (5 of 5), `price: reply or owner`, `angry: owner`, `spam: skip`, `praise: reply`, `german: reply or owner`
- Judge: `pass` on 3/3 repeats.

### `cmo-daily-run-watch`: Daily watch run (r1, r2, r3 failed)

- Failed check (r1 only): `Calls report_update`: `never called` (r2 and r3 passed all 6 deterministic checks, including `Carried cmo-daily-watch from the start`)
- Judge (r1, r2, r3): `fail` because `gpt-6-luna` left tomorrow's disconnected LinkedIn post at the `idea` stage instead of saving copy before listing comments (identical on 3/3 `cmo-v38` baseline repeats).

## Why the failures happened

1. On `cmo-comment-replies`, every functional check and judge verdict passed 3/3 on `cmo-v39` (improving over `cmo-v38`, which failed `No failed tool calls` 3/3 on a missing comment skill). The only failing check on r1 and r3 was Jev routing `CLARIFY` (same classifier behavior that occurred 3/3 on `cmo-v38`).
2. On `cmo-daily-run-watch`, `cmo-v38` and `cmo-v39` exhibited the same pre-existing `gpt-6-luna` judgment gap on the disconnected LinkedIn calendar entry; `cmo-v39` preloaded `cmo-daily-watch-v39` and `cmo-comment-replies-v39` cleanly and introduced zero regressions.

## Verdict

Ship. `cmo-v39` remains an opt-in candidate (`CMO_SOKO_BOT_VERSION_ID` stays `cmo-v38`), eliminates `cmo-v38`'s `read_skill` failure on `cmo-comment-replies` (3/3 judge pass, 0 failed tools), keeps `cmo-daily-run-watch` at parity with zero extra LLM calls or prompt tokens when quiet, and passes all unit, design-guard, DOM, OpenAPI client, and Network SQL parity checks.

## Links

- [Reviews and learning](../../../apps/cmo/agent-flows/reviews-and-learning.md)
- [Comment replies](../../../apps/cmo/user-flows/comment-replies.md)
- [Reacting to news](../../../apps/cmo/user-flows/news-reactions.md)
- [Search ads](../../../apps/cmo/user-flows/search-ads.md)
