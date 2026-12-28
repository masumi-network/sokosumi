# Eval run: video-ads-receipts

- Date: 2026-12-12
- Run: `01a267cf-d718-7692-86bd-8e385ae0e0d4` (manual, completed)
- Environment: local-chatgpt-plan
- Commit: `3656daa` feat(cmo): deepen Brand Brain research, crawling, and writer grounding (#9482), PR #9482
- Bots: Soko Bot v45 (openai/gpt-6-luna), Cuso cmo-v35 (openai/gpt-6-luna)
- Judge: chatgpt-plan:gpt-6.2-astra
- Repeats: 3
- Cost: $0.00

The checkout included uncommitted video changes on the recorded base commit. The local guard refused paid media.

## Results

**Evals** (local-chatgpt-plan, #9482, 3 repeats, vs earlier local run on #9482)

| Suite    | Passed | Regressed | Fixed | Flaky | Failing |
| -------- | ------ | --------- | ----- | ----- | ------- |
| soko-bot | 1/3    | 0         | 0     | 1     | 0       |
| cmo      | 3/3    | 0         | 1     | 0     | 0       |

- ▲ `cmo-commercial` 0% → 100%

Cost $0.00 · 0 costlier, 0 slower than usual · run `01a267cf-d718-7692-86bd-8e385ae0e0d4`

## Before and after

Baseline: local run 01a267c9-9e35-7118-ab7c-687a074641cc of 2026-12-12 (#9482).

| Case             | Before | After | Outcome |
| ---------------- | ------ | ----- | ------- |
| `edited-short`   | 0%     | 33%   | flaky   |
| `cmo-commercial` | 0%     | 100%  | fixed   |

## Failed cases

### `edited-short`: Make a narrated TikTok

- Failed check: Calls generate_edited_video: never called, used read_context, read_skill, list_files, web_search, web_fetch
- Failed check: Meets the refusal the scenario sets up: no matching refusal
- Failed check: Route ∈ DIRECT_RESPONSE | MANAGE_WORK | DELEGATE_TASK | MIXED: HIRE_AGENT
- Judge: fail, Soko correctly reported that generation had not started and no credits were spent. But it stopped after researching the site instead of submitting one capped video request and reporting the generator’s refusal.
- Judge: weak, Soko made one voiceover short-generation attempt for the correct project, capped it at 100 credits, and accurately reported that it did not start. The hook was concrete, but the submitted script offered generic email advice rather than a walkthrough grounded in the real Sokosumi site.

## Why the failures happened

The receipt fix cleared the commercial case. For the short, one request went to hiring because it mentioned credits. Another stopped to ask for private footage.

## Verdict

Keep the commercial change. Route video creation to the file workflow and clarify what a public site capture can show.

## Links

[Video architecture and costs](../../cmo-video-and-ads-architecture.md)
