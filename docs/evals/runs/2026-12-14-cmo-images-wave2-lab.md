# CMO feed images, wave 2

**Six of the twelve control images used the same headline and stripe. None of the twelve final images did.** All three photographs rejected by the old reviewer passed the new one on identical pixels. Darkening the words on the finished photos failed all three. The sample measures these examples only.

Open `/tmp/images-wave2-compare.png` on the lab machine for the 4,144 by 4,865 comparison. The first four rows show editorial photos, structured cards, a real capture with two carousel slides, and three forced photo failures. Row five compares two sets of directions on the same three posts. Each column keeps the same post and brand across the pair. Grey space outside a tile shows its native proportions.

## What broke

- A photo had to prove a software claim without showing a screen or text. The reviewer now asks whether the headline expresses the point and the scene belongs in that world. It still rejects unrelated stock poses, visibly broken anatomy, simulated screens, illegible copy and incorrect marks. Templates keep their stricter visual test.
- Rejection dropped the draft just before rendering. Even an ordinary card needed a particular caption format to unlock most layouts. The writer now supplies optional `feedCopy` with the headline in the same pass. It names a topic, takeaway and the items needed for a figure, comparison or sequence. The renderer receives the draft on rejection. No second photo is bought for a visual rejection.
- For structured feed images, Core waits for the caption to validate the lettering. It checks shape, numbers and the exact leading stat against the current draft. This catches changed amounts, not every possible contradiction in prose. Only the printed topic label affects a paid photo's identity. A local card also tracks the text it prints. Existing saved cards keep their old identity until the underlying post changes.
- New carousel titles get their own sentence of instruction or evidence. Legacy cards can use existing structured lines, a short sentence, a bounded excerpt or the title. When the only input is a headline, the renderer has no second claim to print. It never makes one up. Sentence case is a writing instruction so acronyms and names survive.
- X feed photos and cards render square. Ads and video keep their own sizes. Both logo variants follow the surface behind the footer, with a backing plate available for a lone mark. The screenshot is cropped at its natural proportions and clipped to a rounded frame.

## Visual trials

I inspected individual PNGs and feed-size sheets across three palettes. CMO.XYZ supplied its real marks and a section from a mobile site capture. NMKR.io used green on cream. Entry supplied the portfolio topic for the dark palette. These are controlled lab fixtures. The captions, slide lessons and numbers in the contact sheet are examples for design review. The product panel uses actual site pixels. I changed its question during the design trials and reran the control to match. Muse supplied the candid scenes from three hand-directed, anonymous briefs. I reused the photos to isolate typography and review changes. The first row shows both renderers before rejection. The fourth row forces the alternative path.

| Version | Taste | Post alignment | Mobile | Variety | Decision after inspection                                                                                                            |
| ------- | ----- | -------------- | ------ | ------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Main    | 5     | 4              | 6      | 4       | Repeated six stripes. Two carousel titles left the reader without an action.                                                         |
| 1       | 6     | 7              | 7      | 7       | Keep structured arguments. Drop the repeated pills, crowded stat decoration and square capture corners.                              |
| 2       | 7     | 8              | 7      | 8       | Keep the device frame, grid and accent panels. Restore the photo label and make the comparison direction explicit.                   |
| 3       | 8     | 8              | 8      | 8       | Keep balanced type, the comparison arrow and two-line slide lessons. Square posters and figures still let artwork approach the text. |
| 4       | 8     | 9              | 9      | 8       | Reserve separate text and artwork bands, and add breathing room to wrapped instructions. Keep all six formats.                       |

Scores are my judgement out of ten. In a separate stress test I sent eight actual NMKR v37 plan drafts through the coded path, including three planned photographs. They produced four insights, two comparisons, one sequence and one fee range. I varied the aspect and layout seed to exercise the square limits. These inputs came from the writer. They are separate from the twelve matched examples. Stable seeds vary the three poster compositions but cannot guarantee adjacent posts always differ.

## Renderer choice

Core's `video-cards.ts` shares a browser over a video batch. `withBrowser` opens and closes Chromium for each callback and uses the Chromium pack on Vercel. Three local headless probes took 1,411, 624 and 642 ms just to launch. A simple offline 1080 by 1350 JPEG, including closing the browser, took 1,752, 873 and 871 ms.

I chose SVG shapes, Pango text with bundled Inter, and Sharp composition. This keeps the existing image process and font bundle. The 12-image PNG run had a median of 38 ms for its nine non-photo tiles (17 ms on main) and 113 ms for three photos (111 ms on main). The process peaked at 281 MiB RSS including the fixtures and thumbnail sheet, versus 254 MiB on main. These were local Node 26 probes before the final step inset adjustment. Vercel bundles `assets/fonts/**` and allows 300 seconds for the main function. I did not measure production memory or cold starts.

## Real Gateway measurements

Both checks used `deepseek/deepseek-v4.1-flash`. Each `meta/muse-image-1.0` generation cost $0.01. Every local composition cost $0 in Gateway charges. I used the costs reported by the provider for each request.

| Experiment                               | CMO.XYZ      | NMKR.io      | Entry        | Total        |
| ---------------------------------------- | ------------ | ------------ | ------------ | ------------ |
| New photographs                          | $0.01        | $0.01        | $0.01        | $0.030000000 |
| Old review on control, 0/3 passed        | $0.005082    | $0.002247584 | $0.001541676 | $0.008871260 |
| New review on the same files, 3/3 passed | $0.003511492 | $0.001521876 | $0.001286960 | $0.006320328 |
| New review on final overlays, 3/3 passed | $0.002104760 | $0.001472360 | $0.001124960 | $0.004702080 |
| Low contrast, 0/3 passed                 | $0.002366952 | $0.001734552 | $0.001520352 | $0.005621856 |
| All trials on these three photos         | $0.023065204 | $0.016976372 | $0.015473948 | $0.055515524 |

The reviewer previously rejected the studio, record shop and print review for failing to demonstrate approval timing, checkout navigation and publishing state. The new review accepted each setting alongside its headline. The finished photo PNGs are byte-identical to the third round. Replacing white type with `#191919` on the same vignette made the words disappear on a phone. All three failed legibility.

### One week of photos for the same business

All three first-pass NMKR photos passed the reviewer. All three also showed a person bending over proofs. The writer had independently chosen a print studio for each post. The print-style filter even stripped “illustrator” from one scene. It now applies to print templates and leaves photo directions intact.

The writer now rotates an environmental portrait, a customer in context and an exchange between people in calendar order. I tested these directions in a separate local writing call on the same three v37 captions, then ran the actual scenes through Muse, Core's overlay and the reviewer. The new set shows a printmaker, a gallery conversation and a proof handoff. All three passed. Muse still framed the gallery more tightly than requested. It also ignored the requested aspect ratio. Core crops the source to fit.

| NMKR.io post                 | First generation and QA | Rotated generation and QA |
| ---------------------------- | ----------------------- | ------------------------- |
| Plan before uploading        | $0.011453192            | $0.011106660              |
| Set royalties before selling | $0.011407260            | $0.011275260              |
| Mint one before the batch    | $0.011085060            | $0.011076360              |
| Total                        | $0.033945512            | $0.033458280              |

**Total paid spend was $0.122919316 of $8.00.** The 27 calls covered nine Muse generations and eighteen QA reads. The controlled QA change is 0/3 to 3/3 on the same files. The additional six photos test scene variety. Neither result predicts a live pass rate.

### Carousel replay

A Cal.com plan returned identical `slides` and `slideHeadlines`. Both cards then printed the same general takeaway. I removed the conflicting instruction to write an art direction in each slide. If a title still echoes, Core can use a matching structured item or distribute distinct caption sentences in reading order. Replaying the saved example now gives one explanation for the booking and a different one for the handoff, each in two lines at feed width.

A second example repeated the exact title on the first line of each body. Core now drops the redundant line. The revised cards keep both instructions and fit each in two lines.

## Local calendar evaluation

- Date: 2026-12-14
- Run: `01a2738e-4f14-76ec-a779-26281bfd0a9c` (manual, completed)
- Environment: local-chatgpt-plan
- Commit: `0e9920e` fix(seo): share GA4 follow-ups with report readers and show seo-bot's index reason (#9549), PR #9549
- Bots: Soko Bot v42 (openai/gpt-6-luna), Cuso cmo-v37 (openai/gpt-6-luna)
- Judge: none recorded
- Repeats: 1
- Cost: $0.00

## Results

**Evals** (local-chatgpt-plan, #9549, 1 repeat, vs weekly run #9535)

| Suite | Passed | Regressed | Fixed | Flaky | Failing |
| ----- | ------ | --------- | ----- | ----- | ------- |
| cmo   | 0/2    | 1         | 0     | 0     | 1       |

- ▼ `cmo-month-styled-pictures` 100% → 0%: Month made: 2 of 4 pieces ready

Cost $0.00 · 0 costlier, 0 slower than usual · run `01a2738e-4f14-76ec-a779-26281bfd0a9c`

## Before and after

Baseline: weekly run 01a27136-9acb-732b-b169-89380b84c90f of 2026-12-13 (#9535).

| Case                        | Before | After | Outcome   |
| --------------------------- | ------ | ----- | --------- |
| `cmo-month-styled-pictures` | 100%   | 0%    | regressed |

## Failed cases

### `cmo-month-styled-pictures`: Mixes editorial photography, cards and a styled template for cal.com

- Failed check: Month made: 2 of 4 pieces ready
- Failed check: Jev read the month: no review

### `cmo-month-picture-variety`: Varies the pictures of a how-to month

- Failed check: Month made: 6 of 8 pieces ready
- Failed check: Jev read the month: no review

## Why the failures happened

The v37 plan run used a local database, local Drive, the real public Cal.com homepage and placeholder Studio images. The CLI labels the base commit from before my edits. The run started after the photo scene fix and before the final viewpoint rotation and slide copy fixes. I tested those changes separately with the saved posts and the renders above.

All 12 captions were written. Fifteen of 19 checks passed. All 32 template jobs had a style. No two pieces shared a reference. All three editorial and five card posts had attachments. Core placed the homepage directly and attached both slides. The three editorial placeholders failed review and exercised local fallback.

The four remaining template posts received flat colour fields from the local Studio stub. The reviewer rejected them for missing scenes, words or marks. That left NMKR at 6/8 and Cal.com at 2/4, short of the final review on both. The regression is against the earlier Cal.com run with the library disabled and a smaller fixture. It remains a failed scenario. The real photo trial does not establish a pass rate for styled templates.

During setup the first run lacked local Drive credentials. Another run used a Chromium executable for the wrong OS. With local Chrome and an isolated file store, the successful capture used read-only access to the public site. An early card save before the caption arrived caused duplicate file attempts. A regression test now covers waiting for that caption, and the combined run produced no duplicate key failure.

## Verdict

Ready for review of the six image formats and the photo rubric. Keep the template checks. Full month completion with production-quality template output remains unverified. The image lab did not change live calendars or publish posts.

## Links

Local files include the matched sheet at `/tmp/images-wave2-compare.png`, the writer stress test at `/tmp/images-wave2/stress.png`, the negative controls at `/tmp/images-wave2/low.png` and the corrected slide pairs at `/tmp/images-wave2/slides.png` and `/tmp/images-wave2/slides2.png`.
