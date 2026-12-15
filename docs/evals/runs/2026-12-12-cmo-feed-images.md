# Eval run: cmo-feed-images

- Date: 2026-12-12
- Run: `01a26804-4282-76dc-a1b6-763c4975bf37` (manual, completed)
- Environment: local-chatgpt-plan
- Commit: `fc16ab1` chore(cmo): integrate media processing safeguards from main
- Bots: Soko Bot v42 (openai/gpt-6-luna), Cuso cmo-v32 (openai/gpt-6-luna)
- Judge: none recorded
- Repeats: 1
- Cost: $0.00

## Results

**Evals** (local-chatgpt-plan, fc16ab1, 1 repeat, vs weekly run no commit)

| Suite | Passed | Regressed | Fixed | Flaky | Failing |
| ----- | ------ | --------- | ----- | ----- | ------- |
| cmo   | 0/2    | 0         | 0     | 0     | 2       |

Cost $0.00 · 0 costlier, 0 slower than usual · run `01a26804-4282-76dc-a1b6-763c4975bf37`

## Before and after

Baseline: weekly run 01a267fb-a503-761c-a2bb-3a7154faecf4 of 2026-12-12 (no commit).

Every case passed as often as in the baseline.

## Failed cases

### `cmo-month-picture-variety`: Varies the pictures of a how-to month

- Failed check: Month made: 6 of 8 pieces ready
- Failed check: Jev read the month: no review

### `cmo-month-styled-pictures`: Styles every picture of cal.com's month

- Failed check: Month made: 2 of 3 pieces ready
- Failed check: Jev read the month: no review
- Failed check: The homepage's screenshot sits inside a styled picture: 0 styled pieces with the page placed, 0 jobs sent it to the model

## Why the failures happened

This is a local workflow check. The reference library held twelve local layout fixtures. Studio used its [benchmark image stub](../../../apps/core/src/lib/evals/media-stub.ts), which makes a solid 1024 × 1024 square from the job ID. The image judge correctly rejected those templates because they lacked the requested scene and words. No real provider was billed. The affected posts stayed incomplete and the month review could not run. A blank placeholder also cannot demonstrate homepage placement.

Both cases wrote every post. The variety case had three editorial posts and two card posts. The styled case had one of each, including a two-slide carousel. All seven posts had their expected attachments. All 27 template jobs used a style reference. No two pieces shared a reference. The variety case used one infographic in eight and had no adjacent repeats on a network.

The comparison is against a prior manual run in the same scratch database. The CLI calls that run weekly. It gives no production baseline.

In an earlier run, the writer saved four slide descriptions on a single-image post. The post correctly had one attachment. The writer now limits slides and slide titles to the format's capacity. The regression test supplies stray slides and verifies both fields are absent.

The subsequent retry fix has separate regression coverage. A null card save, refused attachment and thrown update consume three attempts for the same slide. A fourth sync stops and revised copy can start again.

## Verdict

Ready for review. Verify live results before rollout. The local checks exercise routing, attachment and type placement. They cannot establish photo realism or the final quality of a generated template. A successful result needs readable overlay copy, an unobstructed subject, correct logo placement and an accepted branded template.

## Links

[Pipeline audit and cost model](../../cmo-image-quality-architecture.md) · [Renderer tests](../../../apps/core/src/services/cmo-coded-graphics.test.ts) · [Media maker tests](../../../apps/core/src/services/cmo-media-maker.service.test.ts)
