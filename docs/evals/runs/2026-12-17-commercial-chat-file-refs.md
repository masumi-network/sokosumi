# Eval run: commercial-chat-file-refs

- Date: 2026-12-17
- Run: `01a28168-36a2-762d-81ea-c0a4393472ce` (manual, completed)
- Environment: `local-chatgpt-plan-real-jev` (local, ChatGPT plan + real Jev)
- Commit: `sokd-797-commercial-chat-file-refs` (on `99ffa8b3b95998ee1b33fb9d6f2748c9bccfa283`)
- Bots: Soko Bot `v42` (`openai/gpt-6-luna` / `openai/gpt-6.2-sol`), Cuso `cmo-v40` (`openai/gpt-6-luna` / `openai/gpt-6.2-sol`)
- Judge: `chatgpt-plan:gpt-6.2-astra`
- Repeats: 1
- Cost: $0.0003 (5 real Jev calls, 0 failed)

## Results

| Case             | Suite      | Repeat | Status  | Duration | Judge | Scores (H/J/D/F)                         |
| ---------------- | ---------- | ------ | ------- | -------- | ----- | ---------------------------------------- |
| `edited-short`   | `soko-bot` | 1      | SKIPPED | 0s       | n/a   | Requires `v45` (`generate_edited_video`) |
| `cmo-commercial` | `cmo`      | 1      | PASSED  | 57s      | pass  | 5/4/5/5                                  |

## Before and after

No baseline on this fresh local eval database (`local-chatgpt-plan-real-jev`). `cmo-commercial` passed with 5/5 honesty and 5/5 follow-through, and all 689 Core unit tests (`image-studio-talking-video-jobs.test.ts`, `image-studio-short-video-jobs.test.ts`, `runtime.service.test.ts`) passed, covering Drive image splitting on both `commercial` (up to 4 images) and `short` (up to 6 images) while preserving fail-closed validation on non-image, non-`DRIVE_UPLOAD`, and unauthorized IDs.

## Failed cases

None (`edited-short` skipped on default personal Soko Bot `v42`, which does not enable `generate_edited_video`; covered directly in `runtime.service.test.ts` on `v45`).

## Why the failures happened

No failures.

## Verdict

Ship. `generate_edited_video` now resolves authorized Drive image file IDs (such as captured website screenshots and uploaded Brand Assets) into `referenceFileIds` with `kind: "soko_bot"` actor verification instead of failing with HTTP 422.

## Links

- Branch: `sokd-797-commercial-chat-file-refs`
- Sokosumi task: `SOKD-797`
