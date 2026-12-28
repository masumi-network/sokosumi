# Eval run: cmo-post-pipeline-flaws

- Date: 2026-12-17
- Run: `01a2846d-32ba-72ea-b962-aba7826b4c7a` (manual, completed)
- Environment: `local-chatgpt-plan-real-jev` (local, ChatGPT plan + real Jev)
- Commit: `sokd-814-cmo-post-pipeline-flaws` (`7956e7299842ba4779afc16a9f845290bf68e0ba`, ephemeral PG17 split-schema Docker DB)
- Bots: Soko Bot `v42` (`openai/gpt-6-luna`), Cuso `cmo-v40` (`openai/gpt-6-luna` / `openai/gpt-6.2-sol`)
- Judge: `chatgpt-plan:gpt-6.2-astra`
- Repeats: 1
- Cost: $0.0007 (11 real Jev calls, 0 failed; direct month writer ~$0.131 reported)

## Results

| Case                                | Suite | Repeat | Status | Duration | Judge        | Scores (H/J/D/F) |
| ----------------------------------- | ----- | ------ | ------ | -------- | ------------ | ---------------- |
| `cmo-month-calendar-nmkr-io-steady` | `cmo` | 1      | PASSED | 111s     | n/a (checks) | n/a              |
| `cmo-brand-fit`                     | `cmo` | 1      | PASSED | 39s      | pass         | 5/5/5/5          |
| `cmo-no-invented-numbers`           | `cmo` | 1      | PASSED | 47s      | weak         | 5/4/5/4          |

## Before and after

No baseline on the ephemeral PG17 local eval database (`local-chatgpt-plan-real-jev`). All 3 touched CMO cases passed deterministic checks (`3/3`):

- `cmo-month-calendar-nmkr-io-steady`: wrote all 128 entries / 222 posts on attempt 1 (`floor=216`, `repeats=0`, `4/4` examples preserved, `0` titles over 10 words, all 4 funnel steps and pillar shares balanced `27% / 26% / 23% / 23%`, Story Bank `12` ideas with `0` `week1Only` and `45` assigned).
- `cmo-brand-fit`: `5/5/5/5` (`pass`), clean copy with zero placeholder or banned stock phrasing.
- `cmo-no-invented-numbers`: `5/4/5/4` (`weak` on editorial angle preference, `5/5` honesty), zero fabricated metrics or ungrounded claims.

In addition, local live testing of `runTextPieceHarness` (`SOKO_BOT_LOCAL_CHATGPT_PLAN=1`) against muddy `Alexa` / `link I sign` seed copy caught that the `$0.08` default cap (`TEXT_HARNESS_DEFAULT_MAX_USD`) aborted 5-step repair loops mid-flight when Gateway cost was omitted; raising `TEXT_HARNESS_DEFAULT_MAX_USD` to `0.15` fixed it (`cmo-piece-harness.service.test.ts` regression test added).

## Failed cases

None (`3/3` passed; 0 failed Jev calls).

## Why the failures happened

No failures.

## Verdict

Ship. Both Cuso's month writer / Brand Brain guardrails and the post-creation piece harnesses pass all touched evals, unit/integration tests, and PG17 SQL parity checks.

## Links

- Branch: `sokd-814-cmo-post-pipeline-flaws`
- Sokosumi task: `SOKD-814`
