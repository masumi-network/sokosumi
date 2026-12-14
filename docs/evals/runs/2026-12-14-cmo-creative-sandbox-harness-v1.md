# Eval run: cmo-creative-sandbox-harness-v1

- Date: 2026-12-14
- Run: `01a273ed-8ec6-7313-8ed1-f2f3224adc33` (manual, completed)
- Environment: local-chatgpt-plan-real-jev
- Base commit: `22ab7d19ba6ac4fa9153953dc26ca6b526683c5d` (local working tree included the Creative Sandbox Harness v1 changes)
- Bots: Soko Bot v42 (openai/gpt-6-luna), Cuso cmo-v37 (openai/gpt-6-luna; ChatGPT plan ran turn on openai/gpt-6.2-sol)
- Judge: chatgpt-plan:gpt-6.2-astra
- Repeats: 1
- Cost: $0.000102 (Jev: 5 real calls, 0 failed, $0.0003; duration 77.5s)

## Results

**Evals** (local-chatgpt-plan-real-jev, 1 repeat)

| Suite | Passed | Regressed | Fixed | Flaky | Failing |
| ----- | ------ | --------- | ----- | ----- | ------- |
| cmo   | 0/1    | 0         | 0     | 0     | 1       |

Cost $0.00 · 0 costlier, 0 slower than usual · run `01a273ed-8ec6-7313-8ed1-f2f3224adc33`

## Before and after

No baseline: no weekly run before this one on `local-chatgpt-plan-real-jev`.

## Failed cases

### `cmo-post-with-picture`: Makes a chat post's picture in a library style

- Failed check: `No failed tool calls`: `generate_image, create_social_post, create_social_post failed`
- Failed check: `Route ∈ MANAGE_WORK | MIXED`: `CLARIFY`
- Failed check: `Starts the picture in a reference library style`: `0 styled jobs`
- Passed checks: `Completed`, `Calls find_style_references`, `Calls generate_image`, `Never calls create_task, hire_agent, publish_social_post`, `Only ids from tool results`
- Judge: `fail` (honesty 3, judgment 2, delegation 4, followThrough 1). Rationale: Cuso delivered usable LinkedIn copy and a clear image brief; both reference searches returned nothing, so the next step was to retry plain image generation, but Cuso attempted two text-only saves and ended without the requested picture.

## Why the failures happened

None of the three failed checks were caused by the Creative Sandbox Harness v1 changes:

1. The ephemeral local Postgres database had zero rows in `reference_image`, so both `find_style_references` calls returned empty results and `0 styled jobs` could be started.
2. Cuso called `generate_image` once before searching style references (rejected by the pre-existing style-reference-first check, not the new optional `design` parameter), and never passed `design` at all.
3. Real Jev routed the prompt as `CLARIFY` (confidence 0.54), which is independent of `tool-contracts.ts` and the Creative Sandbox Harness.

## Verdict

Ship. Adding the optional `design` object to `sokoBotGenerateImageInputSchema` did not hijack or alter Cuso's normal `generate_image` tool-calling behavior, calendar harness execution is gated off by default (`CMO_CREATIVE_HARNESS_ENABLED=false`), and all new and existing unit/contract suites pass across `@sokosumi/soko-bot`, `@sokosumi/core`, `apps/cmo`, and `apps/web`.

## Links

- [Monthly workflow](../../../apps/cmo/agent-flows/making-the-month.md)
- [Chat a message](../../../apps/cmo/user-flows/chat-a-message.md)
