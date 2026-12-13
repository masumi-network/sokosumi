# CMO image quality lab

**Keep the screenshot, comparison and headline cards. Reject weak photos before delivery.** Of three new editorial shots, only NMKR's earned a place in the final nine. Both paid retries repeated the problem. Using the original headlines made the argument clearer and saved another generation.

## Before and after

Compare `/tmp/astra-imagelab/before.png` with `/tmp/astra-imagelab/split.png` for the selected output. The photo candidates before QA are in `/tmp/astra-imagelab/after.png`.

I inspected all 61 newly rendered lab PNGs individually at source size and in nine contact sheets at 320 pixels per post. The first six sheets each contain nine renders. The last three change only the affected slots and reuse the other files. Each row below compares with the preceding row, except the negative control, which compares with round 4. Scores out of ten are my visual judgments of the sheet. They measure neither engagement nor production pass rates.

| Sheet                        | Taste | Post punch | Phone contrast and type | Product and editorial variety | Incremental USD | USD per slot, rounded |
| ---------------------------- | ----: | ---------: | ----------------------: | ----------------------------: | --------------: | --------------------: |
| Control · `before`           |     4 |          4 |                       6 |                             3 |     0.030000000 |           0.003333333 |
| 1 · `round1`                 |     5 |          4 |                       8 |                             4 |               0 |                     0 |
| 2 · `round2`                 |     6 |          6 |                       8 |                             6 |               0 |                     0 |
| 3 · `round3`                 |     5 |          5 |                       8 |                             6 |     0.038039944 |           0.004226660 |
| 4 · `after`                  |     7 |          6 |                       8 |                             8 |     0.051713972 |           0.005745997 |
| 5 · `retry`                  |     6 |          5 |                       8 |                             7 |     0.024256004 |           0.002695112 |
| 6 · `cards`                  |     6 |          7 |                       9 |                             6 |               0 |                     0 |
| 7 · `split`                  |     8 |          8 |                       9 |                             7 |               0 |                     0 |
| Fault injection · `contrast` |     4 |          4 |                       4 |                             8 |     0.014465856 |           0.001607317 |

- **Control and round 1.** A soldering iron, a pen on a proof and a hand scribbling on paper said little about approval or checkout. Reusing those exact photos isolated the effect of replacing the pale footer with a dark gradient and white type. Addresses grew. The chart's nominal label and value sizes grew from about 8 and 10 pixels to 15 and 19 at feed width. Discard the oversized title and comparison that left “time” and “site” stranded.
- **Round 2.** Keep the tighter title, proportional bars, contrasting result row, larger number and distinct carousel cover. Fitting the entire tall screenshot left only about 167 pixels across for the product.
- **Rounds 3 and 4.** Asking for a consequential moment alone produced a blank planner, fake phone grid and generic laptop reaction. Asking for an interaction with screens turned away yielded a hesitant shopper choosing among collectibles. That shows renewed choice, though the checkout comparison is stronger. CMO's emptying studio looked better but missed sign-off. Entry's blank board still said nothing about a portfolio going live. Keep the full-column screenshot excerpt, about 272 pixels wide. Small secondary text inside the source capture still needs zoom.
- **Rounds 5 to 7.** Feeding the rejection back to Muse produced another blurred walk and another raised palm. Discard the paid retry. Two plain cards looked alike and broke “Ready Tuesday. Still waiting Friday.” across the wrong lines. Splitting at the sentence boundary makes the delay visible. Entry's single-sentence argument gets larger type and a strong rule. The cost is a more type-heavy feed.
- **Negative control.** Only the foreground changed, from white to `#191919` on the same shaded photos. The reviewer marked all three unreadable, including the previously accepted NMKR frame. It also misdiagnosed clipping on Entry. The full-size file shows intact letters with insufficient contrast.

### Controls and costs

The nine positions stayed fixed. The first row uses frozen LinkedIn writer drafts from cmo.xyz (missed sign-off), nmkr.io (checkout diversion) and Entry (portfolio sync versus approval). The other six are controlled fixtures for CMO's actual onboarding panel, NMKR's checkout comparison, Entry's 24-hour preview, a CMO chart and two Entry carousel slides. The 25% and 75% values are synthetic geometry checks. I used fixed light, dark and cream palettes to stress contrast, a real CMO logo and a crop from the public CMO features preview. The control exercised the old card renderer, which ignored the capture. It does not establish how a particular legacy generated template would have looked.

I ran Core's `renderFeedImage` with bundled Inter at 1080 × 1350, except the 1600 × 900 chart. Studio saves JPEGs in production. The lab used PNGs and tested the saved JPEG path separately. Gateway's Muse ignored the requested 4:5 ratio and returned 1920 × 1280 sources. All received the same cover crop. Generation was unseeded. This tests the media stages on fixed posts, with a small art-direction call in place of a full month write.

**Total Gateway and Muse spend was $0.158475776 of $12.00.** Every generation cost $0.01, every local render $0. Two `openai/gpt-6-luna` calls for three briefs each cost $0.0003111 and $0.0004389. Eleven `meta/muse-image-1.0` calls cost $0.11. Seventeen `deepseek/deepseek-v4.1-flash` checks cost $0.047725776. Direct fal requests stopped before billing. The plan run cost $0. The ledger counts each Gateway response once. Round 3 includes the first control review. Round 4 includes the stricter review of three sets.

| Vision check (USD per image) |         CMO |        NMKR |       Entry |
| ---------------------------- | ----------: | ----------: | ----------: |
| First rubric, control        |   0.0025989 | 0.002923476 | 0.002206468 |
| Final rubric, control        | 0.002373276 | 0.002249676 |  0.00168326 |
| Final rubric, round 3        |  0.00342686 |  0.00165626 |  0.00236006 |
| Final rubric, round 4        |  0.00231236 |  0.00245846 |  0.00275486 |
| Paid retry                   | 0.002154552 |      Reused | 0.002101452 |
| Negative control             | 0.002251752 | 0.005611452 | 0.006602652 |

Replaying just the selected path costs $0.03796458 for nine slots, or $0.03796458 / 9 per image. Allocating the last brief call equally puts the three photo decisions at $0.01245866, $0.01260476 and $0.01290116, including the two that became cards. The other six cost $0. This excludes storage, compute and earlier writing.

## Pipeline audit

1. `cmo-visual-mix.ts` schedules photo, template, card, template, photo, card per network. The month writer in `soko-bot-runtime/cmo-month-writer.ts` chooses distinct prints by purpose and nearby kinds, with at most one infographic in four. This varied the reference while leaving the scene generic. Direction now asks which action would change if the post's argument changed.
2. `cmo-picture-style.service.ts` caches layout by print and brand appearance by DESIGN.md. `cmoStyleInks` selects palette roles by lightness and saturation. Those roles alone cannot guarantee readable type. `cmo-coded-graphics.ts` now checks text against the actual surface at 4.5 to 1, puts bright accents behind contrasting text and shades even a white photo before adding type.
3. `cmo-media-maker.service.ts` previously routed every named capture to a template, then withheld screenshots from new artwork to prevent fabricated UI. `screen-composite.ts` serves older in-flight jobs. A single named page or section with a short headline now goes straight from the project's files to a measured card. Missing captures consume the existing three-attempt card limit. Product photos, multiple references and owner remakes retain their routing.
4. Feed cards use Sharp, Pango and bundled Inter. The SVG layers handle shading. `brand-overlay.ts` handles logo surfaces. HTML and Chromium in `video-cards.ts` serve video cuts. The workbench sends raw scenes and uses a fixed price, so it cannot establish the final feed quality or billed cost.
5. Previously, `style-check.ts` checked styled candidates while a composed photo could attach unchecked. The first experimental rubric accepted NMKR's pen. The final rubric rejected all six earlier shots and both paid retries. `checkPicture` records the first verdict per job. Photos and templates get the post and a phone preview alongside the larger picture. The second photo attempt after visual rejection is a local card. Technical failures keep the existing limits. The styled picker still has three Muse alternatives and at most one remake. The eval now checks for a rendered card filename, and a service test verifies the saved pixels.

## Results

I ran `SOKO_BOT_PLAN_REAL_JEV=0 pnpm evals:local --plan --cases cmo-month-picture-variety,cmo-month-styled-pictures` on 2026-12-13. The local run used Soko Bot v42, Cuso cmo-v35 and Studio stubs, with no separate judge recorded. The CLI identifies the starting commit `71a72bbd0e` by its original PR. This run started before the local headline fallback, verdict-write and caption-cache fixes. After integrating the newer month writer from #9537, I verified that both page and section IDs survive its filter only for eligible cards. The targeted suites cover those changes, including unknown IDs and short-video references. No weekly baseline exists in the scratch database.

**Evals** (local-chatgpt-plan, #9535, 1 repeat)

| Suite | Passed | Regressed | Fixed | Flaky | Failing |
| ----- | ------ | --------- | ----- | ----- | ------- |
| cmo   | 1/2    | 0         | 0     | 0     | 1       |

Cost $0.00 · 0 costlier, 0 slower than usual · run `01a27136-9acb-732b-b169-89380b84c90f`

## Failed cases

### `cmo-month-picture-variety`: Varies the pictures of a how-to month

- Failed check: Month made: 5 of 8 pieces ready
- Failed check: Jev read the month: no review
- Failed check: At most one picture in four is an infographic: 0 of 0 (no styled pictures)
- Failed check: Neighbouring pictures on a network take different kinds of print: all different

## Why the failures happened

The NMKR case wrote all eight posts. Only five were ready, so the month did not reach review. The local library had layout fixtures but its access flag was off. There were no styled pictures to compare. The “all different” diagnostic describes an empty set. The Cal.com case finished all three posts and its second review. I verified the homepage pixels on the saved “Where Team Booking Starts” card. The reference checks were skipped during generation. A separate replay on the saved Cal.com posts passed five of six checks, including page placement and both slide titles. It failed style coverage (0 of 3 jobs). The screenshot check inspects styled jobs only. NMKR had 12 Studio stubs with 10 visual rejections, including solid backgrounds with no scene. The lane reset unlinked its posts before replay.

The plan run exercises scheduling and attachment with placeholder Studio output. It cannot measure real generated artwork. The photo scores above use the separate paid renders. I also saw duplicate renders of the same capture. Caption-only edits could change its key. The card key now tracks the chosen capture and headline without hashing unused caption text.

## Verdict

Ready for review. Keep the measured layout changes, original captures, stricter visual review and local fallback. The strongest evidence is for contrast, comparison hierarchy and avoiding two weak paid retries. The sample is too small to predict which photos will pass in production. The incomplete NMKR month and styled template coverage remain open.

## Links

The local lab directory is `/tmp/astra-imagelab/`. Each sheet name in the table maps to `<name>.png` and `<name>/0.png` through `8.png`. The sources, prompts, verdicts and exact Gateway charges are alongside them in `posts.json`, `*prompt.json`, `*finalqa.json` and `wire.jsonl`. The separate plan run saved `eval/actual-cards.jpg`. These are temporary local files.

[Pipeline design](../../cmo-image-quality-architecture.md) · [Raster tests](../../../apps/core/src/services/cmo-coded-graphics.test.ts) · [Delivery tests](../../../apps/core/src/services/cmo-media-maker.service.test.ts)
