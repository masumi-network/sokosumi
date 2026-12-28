# Eval run: video-ads-initial

- Date: 2026-12-12
- Run: `01a267c9-9e35-7118-ab7c-687a074641cc` (manual, completed)
- Environment: local-chatgpt-plan
- Commit: `3656daa` feat(cmo): deepen Brand Brain research, crawling, and writer grounding (#9482), PR #9482
- Bots: Soko Bot v45 (openai/gpt-6-luna), Cuso cmo-v35 (openai/gpt-6-luna)
- Judge: chatgpt-plan:gpt-6.2-astra
- Repeats: 1
- Cost: $0.00

The checkout included uncommitted video changes on the recorded base commit. The local guard refused paid media.

## Results

**Evals** (local-chatgpt-plan, #9482, 1 repeat)

| Suite    | Passed | Regressed | Fixed | Flaky | Failing |
| -------- | ------ | --------- | ----- | ----- | ------- |
| soko-bot | 0/1    | 0         | 0     | 0     | 1       |
| cmo      | 0/1    | 0         | 0     | 0     | 1       |

Cost $0.00 · 0 costlier, 0 slower than usual · run `01a267c9-9e35-7118-ab7c-687a074641cc`

## Before and after

No baseline: no weekly run before this one on this environment.

## Failed cases

### `edited-short`: Make a narrated TikTok

- Failed check: Route ∈ DIRECT_RESPONSE | MANAGE_WORK | MIXED: DELEGATE_TASK
- Judge: fail, Soko checked the real site and made one voiceover-short request for the correct project with a 100-credit cap. The generator refused the request before a job started. Although the reply correctly says there is no finished video or post, “started video” contradicts the tool result and leaves the owner unsure whether a render is underway.

### `cmo-commercial`: Make a commercial for review

- Failed check: No failed tool calls: upload_file failed
- Judge: fail, Cuso made one commercial-generation request with a clear 30-second, 9:16 booking flow and the correct 1,500-credit cap. The generator refused it before production started. The inline storyboard was useful, but “started video” contradicts the refusal, and “didn’t render” does not resolve whether a job started.

## Why the failures happened

The receipt described a refused video as started. Cuso also tried to upload a substitute file. The short took the task route.

## Verdict

Hold for a clear refusal and a check that no substitute work starts.

## Links

[Video architecture and costs](../../cmo-video-and-ads-architecture.md)
