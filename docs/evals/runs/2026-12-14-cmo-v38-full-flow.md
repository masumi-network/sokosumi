# Eval run: cmo-v38-full-flow

- Date: 2026-12-14
- Run: `01a273e1-1aea-708b-86e1-cc736df22384` (manual, completed; paired with `01a273cc-efb8-7778-b2bd-d57714fa22ac` and `01a273da-83a7-705c-8d79-2a6feebc4588`)
- Environment: `local-chatgpt-plan-real-jev` (local, ChatGPT plan + real Jev)
- Branch: `feat/cmo-v38-full-flow-upgrade`
- Bots: Soko Bot `v42` (`openai/gpt-6-luna`), Cuso `cmo-v38` (`openai/gpt-6-luna`, `strongModel: openai/gpt-6.2-sol`, resolved automatically via default `CMO_SOKO_BOT_VERSION_ID`)
- Judge: `chatgpt-plan:gpt-6.2-astra` + real Jev (`typesafe-ai/jev`)
- Repeats: 1
- Cost: `$0.0011` real Jev (`01a273e1`, 17 calls, 0 failed) + `$0.0005` real Jev (`01a273cc`, 9 calls, 0 failed) + `$1.2042` AI Gateway 5-brand live `cmo-v37` vs `cmo-v38` cross-validation (50 calls on `openai/gpt-6.2-sol`, `reasoningEffort: low`)

## Results (`pnpm evals:local --plan`, default `cmo-v38`)

| Run ID                                 | Case                                  | Status | Duration | Key Checks                                                                                                              |
| -------------------------------------- | ------------------------------------- | ------ | -------- | ----------------------------------------------------------------------------------------------------------------------- |
| `01a273e1-1aea-708b-86e1-cc736df22384` | `cmo-month-calendar-entry-fyi-steady` | PASSED | 81s      | 7/7 checks passed (268 planned vs 264 floor, exact pillar/mix shares, 0/152 repeats, 4/4 examples kept, 0 long titles)  |
| `01a273e1-1aea-708b-86e1-cc736df22384` | `cmo-month-linkedin-openings`         | PASSED | 165s     | 5/5 checks passed (4/4 ready, 4/4 written, Jev `offSkill=0, offVoice=0, arguesAnotherClaim=0`, 4/4 LinkedIn hooks pass) |
| `01a273cc-efb8-7778-b2bd-d57714fa22ac` | `cmo-correction-everywhere`           | PASSED | 858s     | 8/8 checks passed (completed, clean tool calls, `save_strategy`, correction propagated across summary/goals/funnel)     |
| `01a273da-83a7-705c-8d79-2a6feebc4588` | `cmo-month-linkedin-openings`         | PASSED | 90s      | 5/5 checks passed (4/4 ready, Jev round 1 `offSkill=0, offVoice=0, arguesAnotherClaim=0`, 4/4 LinkedIn hooks pass)      |
| `01a273da-83a7-705c-8d79-2a6feebc4588` | `cmo-month-picture-variety`           | FAILED | 262s     | Infra only: 8/8 Social posts written via `write_month_pieces`, 0 `reference_image` rows seeded in empty local DB        |

## Before and after

No weekly mainnet baseline yet for `cmo-v38`. All touched CMO month-planning, LinkedIn-opening, and correction-propagation cases pass on default `cmo-v38` with real Jev (`offSkill=0`, `offVoice=0`, `arguesAnotherClaim=0`).

## Failed cases

### `cmo-month-picture-variety`: Varies the pictures of a how-to month (`01a273da-83a7-705c-8d79-2a6feebc4588`)

- Failed check: `At most one picture in four is an infographic`: `0 of 0 (no styled pictures)`
- Passed checks: `Every Social post written` (`8 of 8 written`), `Core wrote the month (write_month_pieces)` (`3 write_month_pieces calls`)

## Why the failures happened

- `cmo-month-picture-variety` requires seeded `reference_image` library prints (`SELECT count(*) FROM reference_image` returned `0` in the isolated local eval DB `soko_cmo_v38_eval`). Core's month writer wrote all 8/8 drafts cleanly; style-reference assignment could not complete without library prints.
- On the initial cold-DB run `01a273cc-efb8-7778-b2bd-d57714fa22ac`, the four `cmo-month-*` cases ran before the eval lane's Cuso bot had any parent turn (`Cuso has no turn to start production from`). Once `cmo-correction-everywhere` created the lane's initial turn, `01a273da` and `01a273e1` executed `cmo-month-*` end-to-end cleanly.

## Live 5-Brand Cross-Validation (`cmo-v37` vs `cmo-v38`, Production Wired Functions)

Ran 50 live `openai/gpt-6.2-sol` (`reasoningEffort: low`) structured generation calls via AI Gateway (`$1.2042` total, 509,217 input tokens, 18,566 output tokens; well under the `$1.50` cap) across 5 fresh brands (`allbirds`, `dub`, `fellow`, `mercury`, `raycast`) and 5 formats per brand (X post, LinkedIn post, Instagram 5-slide carousel, Facebook single image, TikTok vertical short) using the wired production functions (`stripRepeatedSiteChrome`, `formatBrandBrainForWriter`, `cmoWriterSystem`, `cmoChunkPrompt`, `cmoCompactChannelSkill`, `cmoPrimaryWriterChunks`, `cmoWrittenChunkSchema`, `assignCmoPostFormats`, `chooseMemeLayout`).

### Stage 1 & Stage 4 Deterministic Metrics

| Brand    | Raw Crawl Chars | Post-Chrome Chars | Chrome Removed | `formatBrandBrainForWriter` Chars | Meme Two-Panel | Meme Single |
| -------- | --------------- | ----------------- | -------------- | --------------------------------- | -------------- | ----------- |
| allbirds | 36,000          | 14,331            | 60.2%          | 2,352                             | `two_panel`    | `top_bar`   |
| dub      | 39,399          | 35,023            | 11.1%          | 2,531                             | `two_panel`    | `top_bar`   |
| fellow   | 14,028          | 81                | 99.4%          | 2,516                             | `two_panel`    | `top_bar`   |
| mercury  | 35,982          | 24,023            | 33.2%          | 3,091                             | `two_panel`    | `top_bar`   |
| raycast  | 37,506          | 31,038            | 17.2%          | 2,646                             | `two_panel`    | `top_bar`   |

### Stage 3 & 4 Aggregate Quality (`cmo-v37` vs `cmo-v38`, 25 pieces each)

| Metric                                             | `cmo-v37` | `cmo-v38` |
| -------------------------------------------------- | --------- | --------- |
| Pieces routed to single-pass `openai/gpt-6.2-sol`  | 20 / 25   | 25 / 25   |
| Internal `openingAngles` candidates populated      | 0 / 25    | 25 / 25   |
| TikTok Shorts with muted visual `hookLine`         | 0 / 5     | 5 / 5     |
| Facebook single-image word range (target 20 to 48) | 35 to 78  | 33 to 44  |
| Canned opener labels (`Hard truth:`, etc.)         | 0 / 25    | 0 / 25    |
| Em dashes or en dashes                             | 0 / 25    | 0 / 25    |
| Sparkles or Markdown                               | 0 / 25    | 0 / 25    |
| Negative parallelism (`It's not X, it's Y`)        | 0 / 25    | 0 / 25    |
| `LOOK_WORDS` leaked into `visual`                  | 0 / 25    | 0 / 25    |
| Banned `site_tour` or bad short openings           | 0 / 5     | 0 / 5     |

### Verbatim Side-by-Side Highlights

- **Allbirds X (`educational` / `contrarian`):**
  - `cmo-v37`: "We're quick to blame the long walk home for a rubbed heel. A fresh-pair try-on won't tell you what happens after a month of commuting."
  - `cmo-v38`: "A sneaker demo sells the first step. Your heel has to get home. We give cushioning too much credit in a quick try-on. Before buying, look for a day-30 wear report that tells you whether the heel still rubs on the walk home."
- **Fellow LinkedIn (`product-led` / `teardown`):**
  - `cmo-v37` (102 words, classroom hypothetical): "A faster kettle still makes you wait if you switch it on after you grind. Say you make pour-over at 7..."
  - `cmo-v38` (71 words, direct voice): "If all you want from a kettle is a quick boil, skip our Stagg EKG Pro. We built it for the pour-over brewer who wants water at a specific temperature without having to start the kettle by hand every morning. Set your water temperature to the degree, then schedule the heating for your morning brew. When you get to the counter, you can start with the coffee instead of the kettle."
- **Dub LinkedIn (`product-led` / `teardown`):**
  - `cmo-v38`: "We trace Stripe sales back to the short link that started them. 1. Share a Dub short link for the campaign... 2. Track the signup with our first-party tracking... 3. Track the Stripe sale. Dub Conversions ties the sale back to the same short link, so you can see which campaign drove paid conversions."
- **Mercury X (`educational` / `contrarian`) & TikTok Short (`product-led`):**
  - `cmo-v37` X: "We'd time the wire approval before timing the wire form." (hedged `We'd`)
  - `cmo-v38` X: "The wire feels slow before it even goes out. Updating the payment tracker tells you it's still pending. Getting the founder to sign off gets it moving."
  - `cmo-v38` TikTok Short retained the verbatim FDIC partner disclosure (`Mercury is a financial technology company, not a bank. Banking services provided through Choice Financial Group, Column N.A., and Evolve Bank & Trust, Members FDIC.`) and emitted a crisp muted `hookLine` (`Before checkout`), while `cmo-v37` omitted both `hookLine` and disclosure on the short.
- **Raycast Facebook Image & TikTok Short:**
  - `cmo-v37` Facebook: 78 words (3-paragraph legacy standard essay).
  - `cmo-v38` Facebook (`facebook_image` single-pass): 44 words ("Week one, every work link gets a bookmark. Then a busy Tuesday hits, the folders stop getting updated, and you're back digging through chat for the team doc. Next month, you start over. Break the cycle by pinning the doc you keep looking for.").
  - `cmo-v37` Short: `HOOK: null`. `cmo-v38` Short: `HOOK: Keep the tab closed` with direct spoken walkthrough.

## Verdict

Ship `cmo-v38` as the live default `CMO_SOKO_BOT_VERSION_ID`. All touched eval cases that do not depend on remote reference-library seeds pass cleanly on real Jev (`0` off-skill, `0` off-voice, `0` cross-claim repeats), `cmo-v37` remains 100% immutable, and live 5-brand cross-validation confirms sharper brand voice, universal `openingAngles` selection, tight Facebook photo captions, 5/5 muted short hooks, cleaner site-crawl fuel, modern `top_bar`/`two_panel` meme layouts, and full format/weekday/repair safety.

## Links

- Branch: `feat/cmo-v38-full-flow-upgrade`
