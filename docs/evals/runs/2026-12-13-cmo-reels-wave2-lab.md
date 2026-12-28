# Short video craft lab · 13 December 2026

The old editor advanced to the next product picture whenever it split a long sentence. It ran out of pictures and cut to a homepage on 13 of 32 beats. On Cal.com the voice said “that answer sends the enterprise deal” over a Google sign-up button. Keeping the routing question on screen until the voice finishes makes the choice easier to understand.

**The final cuts won 6 of 6 blind comparisons.** The largest gain was picture-to-voice fit, from 2.00 to 3.67 out of 5. The opening improved only from 2.83 to 3.00. These are editorial ratings on three English briefs, with no audience retention or conversion data. The experiment cost **$1.750641093** against a $6 limit.

[Baseline log with scripts, cuts and captions](reels-wave2/before.md) · [Final log with scripts, cuts and captions](reels-wave2/after.md) · [Every blind vote](reels-wave2/scores.csv) · [Gateway charges](reels-wave2/costs.csv)

## Final scores

Read each row as **hook at 1.5 s / voice alignment / legibility and safe zones / pace and variety**. Parentheses give the unweighted mean. The scale runs from 1 (unusable) through 3 (competent but replaceable) to 5 (exceptional). Each brief got two separate calls with X and Y reversed. The model saw no stage labels. Scores use the last verified MP4 for each brand.

| Video          | Before                           | After                            | Picks for new |
| -------------- | -------------------------------- | -------------------------------- | ------------- |
| CMO.xyz Reel   | 3 / 2 / 3 / 2 (2.50)             | 3 / 3.5 / 3 / 3.5 (3.25)         | 2/2           |
| Cal.com TikTok | 2.5 / 2 / 3 / 2 (2.38)           | 3 / 4 / 3.5 / 3 (3.38)           | 2/2           |
| NMKR Short     | 3 / 2 / 3 / 2 (2.50)             | 3 / 3.5 / 3 / 3 (3.12)           | 2/2           |
| Mean           | 2.83 / 2.00 / 3.00 / 2.00 (2.46) | 3.00 / 3.67 / 3.17 / 3.17 (3.25) | 6/6           |

## Method

- Started on main at `8362e29a7c` with #9538 and #9539 merged. Kept the original editor for controls and fast-forwarded the worktree to `863fd09eab` after #9540. Used the CMO.xyz and NMKR Workbench strategies and the Cal.com eval strategy. For each, fixed a single product-led voiceover, buyer, two available product sections, site, channel, accent and facts. The writer picked the order. The baseline and final both had the same choices.
- Ran Core’s `cmoPrimaryWriterChunks`, `cmoWriterSystem`, `cmoChunkPrompt`, structured output, applicable humanizer, `cmoShortOf`, `screenHook` and opening check. Used real Gateway requests. For generated openings, sent the image prompt to `bfl/flux-3.1-image` at 720 × 1280. The stills vary between generations. The separate edit comparison fixes all pictures.
- Captured public pages in local Chromium at a 360 × 640 CSS viewport. Used [CMO.xyz](https://www.cmo.xyz/) and [approval controls](https://www.cmo.xyz/features), [Cal.com](https://cal.com/) and [routing](https://cal.com/routing), and stills from the [NMKR Pay checkout tutorial](https://docs.nmkr.io/nmkr-studio/set-up-sales/nmkr-pay/fiat-eth-and-sol-payment). An early NMKR pilot used an older paper-wallet description. Discarded it before scoring and used the documented temporary custody flow on both sides. Its $0.011225352 remains in the bill.
- Synthesized speech locally sentence by sentence with Samantha at 172 wpm. Timed words with MLX Whisper large-v3-turbo and Core’s spelling alignment. Used Core’s picture fitting, site fitting, short planner, `editShortVideo`, FFmpeg and burned subtitles. Captured the actual 1080 × 1920, 30 fps masters at the review boundary. No hosted video generator, paid speech, database, posting, music or logo outro. This tests the creative path through export. It does not measure the production voice, job queue or a platform’s live UI.
- Across 34 exports, FFmpeg decoded 16,600 frames. A separate Gemini 3.8 Flash inspection saw every frame as a 90 × 160 tile, 90 per grid, with larger caption pages, cut times and scripts. I read the scripts, checked the caption sequences and inspected the larger five-frame sheets at 0.5, 2 and 4 seconds, midpoint and final frame. I used the tiles to check cuts and blank frames and the larger sheets to check type. The logs preserve the sample times, shot descriptions and master hashes without embedding the captures. The blinded visual comparisons used those five frames plus one per second, timed lines and captions. They did not judge audio quality.
- Kept three questions separate. Does the script persuade on its own? Does the edited picture support it? Does the production reviewer allow delivery? One model made both order-swapped judgments per pair, so the six votes share model biases. A separate masked reader checked the leading scripts and first-pass renders. This is a small creative test on the same briefs used for development.

## Round 1 · What went wrong on main

[See the 32 beats, 100 caption groups and 1,743 frames summarized by master](reels-wave2/before.md). All three original scene directions independently asked for cold or cooling coffee. The subjects changed, but the same desk prop did most of the storytelling.

| Brief                                                               | What the baseline MP4 actually shows                                                                                                                                                                            | What the verified MP4 shows                                                                                                                                                                                                          |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| CMO.xyz Reel, delegate a sprint week while retaining budget control | 20.53 s. The 2 s crop starts mid-word at “ek’s plan”. The 4 s landing page interrupts the sprint story. The last “budget” lands on “One calm screen.” Five page inserts.                                        | 13.90 s. Dinner plate and pen at 0.5 s, full queue at 6.97 s, paid approval at 13.87 s. The weekly view still has fine type and takes 4.38 s to arrive.                                                                              |
| Cal.com TikTok, choose a specialist or share calls                  | 19.50 s. The company-size question appears while the rep is still handing a meeting back. At 9.77 s the answer routes over “Sign up with Google”. At 19.47 s the crop says “Get Rickrolled”. Four page inserts. | 16.33 s. A hand passes a blank card, the company-size question stays at 4 and 8.17 s, then the round-robin list lands on “the next rep”. The question holds too long to feel like a live demo.                                       |
| NMKR Short, enable cards for eligible NFT sales                     | 18.07 s. Buyer payment narration over seller settings at 4 s, “Verified” over “Get Started” at 9.03 s and a mostly empty dotted section at 18.03 s. Four page inserts.                                          | 18.60 s. Card and billfold at 0.5 s, enablement toggle at 4 and 9.30 s, Credit Card selected at 18.57 s. The app qualifier matters because the opening shows a physical wallet. The receipt does not demonstrate subsequent custody. |

## Round 2 · Give the writer one decision to explain

On v37, `singlePassSocialPosts` originally covered eligible X and LinkedIn originals. The three shorts went to DeepSeek V4.1 Flash and a second DeepSeek editorial pass. CMO’s first draft opened “Sprint week. The posts aren't written.” The rewrite prefixed two sentences that repeated the title. The hook validator accepted both. Valid length alone gave no reason to keep watching.

Kept the existing v37 switch and strong model (`openai/gpt-6.2-sol` in these runs) for original educational and product-led TikTok videos, Reels and Shorts. An eligible original now gets a single pass. Offers, copies, other approaches and earlier versions retain their routing. The prompt asks for a concrete consequence in the first breath, a complementary two-to-five-word title, then one sentence per selected picture. It keeps eligibility and exclusions in the story. The same hook validation still runs.

| Script trial against the same baseline                     | Example title from CMO      | Candidate picks | Paired mean before / after |
| ---------------------------------------------------------- | --------------------------- | --------------- | -------------------------- |
| A · tighten and shorten                                    | No blank check              | 3/6             | 3.29 / 3.21                |
| B · human cost of the problem                              | Keep ad spend separate      | 4/6             | 3.17 / 3.58                |
| C · literal product evidence                               | You approve ad spend        | 3/6             | 3.38 / 3.42                |
| D · consequence, visible choice and payoff with conditions | Protect your release window | 5/6             | 2.96 / 3.83                |

The judge rescored the baseline each time. Compare within each pair. D won on both orders for CMO and NMKR. Cal split evenly, with the same mean for both scripts. A separate reader given masked scripts preferred D on all three, including Cal’s distinction between specialist and interchangeable hosts. NMKR’s “They” could still refer to the sellers. Scores below use **hook / checkable proof / spoken copy and title / progression to payoff**.

| Video          | Before                           | After                            | Picks for new |
| -------------- | -------------------------------- | -------------------------------- | ------------- |
| CMO.xyz Reel   | 2.5 / 3 / 2 / 3 (2.62)           | 4 / 4 / 4 / 4 (4.00)             | 2/2           |
| Cal.com TikTok | 3.5 / 4 / 3.5 / 3.5 (3.62)       | 3.5 / 4 / 3.5 / 3.5 (3.62)       | 1/2           |
| NMKR Short     | 2.5 / 3 / 2.5 / 2.5 (2.62)       | 4 / 4 / 3.5 / 4 (3.88)           | 2/2           |
| Mean           | 2.83 / 3.33 / 2.67 / 3.00 (2.96) | 3.83 / 4.00 / 3.67 / 3.83 (3.83) | 5/6           |

## Verbatim titles and voiceovers

### CMO.xyz Reel

**Before · Hand over posts, keep your budget**

> Hand over the week of social posts. Keep the ad budget. Sprint week, and the posts aren't written. Cuso crawls your site into a Brand Brain and proposes one strategy for the month. Approve it once, and a week of posts and short videos gets written, designed and scheduled. Paid spend stays separate, waiting on you, so handing over the calendar never hands over the budget.

**After · Protect your release window**

> Launch posts slip during sprints, and you’re back at your desk writing them after dinner. Once you approve the monthly strategy, we use your site to prep the week’s posts and short videos in one place. If you want to run ads, we wait for your approval before spending.

### Cal.com TikTok

**Before · Route demos to the right rep**

> Inbound demo lands on the wrong rep, and nobody wants to be the one who hands it back. Two ways we route it instead. If the routing form asks how many people work at the company, that answer sends the enterprise deal to the enterprise team before the meeting is booked. Everything else goes round robin, so calls spread across teammates instead of stacking on one calendar.

**After · Team fit before availability**

> The wrong rep gets booked, and now you’re looking for cover. If larger accounts need specialists, use our routing form to ask how many people work at the company and send those buyers to your enterprise team before they book. If any rep can host, our round robin shares bookings so you don’t have to pick the next rep.

### NMKR Short

**Before · Pay by card, no wallet**

> Your buyer has a card. They do not need a wallet first. The buyer pays by card, Crossmint creates a temporary custodial wallet and receives the NFT for them. Verified sellers can enable card checkout for eligible NFT sales, not fungible tokens. You turn it on in NMKR Pay, no minting backend to build.

**After · No wallet app needed**

> No wallet, just a card, and your buyer’s ready to pay. In our NMKR Pay checkout, verified sellers can enable card payments for eligible NFT sales, not fungible token sales. They select Credit Card, and once they pay, the NFT goes to a temporary custodial wallet Crossmint creates for them.

## Round 3 · Isolate the editor

[Old edit](reels-wave2/old-edit.md) · [New edit](reels-wave2/new-edit.md). Held D’s scripts, audio, word timings, public product pictures and site captures fixed, including a fixed first picture in place of generated photography. Each side has 25 cuts and 1,465 frames. Page inserts fell from nine to zero. The new edit won both ways for each brand. A separate comparison changing the script as well, still with product pictures, won 5/6 (2.46 to 3.21).

| Video          | Before                           | After                            | Picks for new |
| -------------- | -------------------------------- | -------------------------------- | ------------- |
| CMO.xyz Reel   | 3 / 2.5 / 2.5 / 2.5 (2.62)       | 3 / 4 / 3 / 3 (3.25)             | 2/2           |
| Cal.com TikTok | 3 / 2 / 3 / 2 (2.50)             | 3 / 4 / 3 / 3 (3.25)             | 2/2           |
| NMKR Short     | 2.5 / 2 / 2.5 / 2 (2.25)         | 3 / 2.5 / 3.5 / 2 (2.75)         | 2/2           |
| Mean           | 2.83 / 2.17 / 2.67 / 2.17 (2.46) | 3.00 / 3.50 / 3.17 / 2.67 (3.08) | 6/6           |

- The planner already knew the sentence of every cut. Use that index for ordered voiceovers. A pacing cut within a sentence carries the same pan or zoom forward. The next product shot waits for the next sentence. The site remains available when pictures run out. A lone sentence can still vary shots.
- The safe rectangle was already x 120 to 900, y 240 to 1260. Picture fitting let near-portrait screenshots fill the frame and lose their edges. Keep near-native photos full bleed at 94% retained area or better. Reserve space for the hook, two caption lines and movement on other vertical inserts. A first attempt shrank tall screens too far. A bounded top-to-bottom scroll now uses the available width, with content height capped at 1.5 times the viewport.
- Raise vertical title size from 58 to 76 and keep it across early subcuts for up to two seconds. Reduce overscan from 10% to 5% and darken the inset background. A short third word can stay with its phrase within 15 characters and 1.4 seconds. Caption groups fell from 83 to 80 in the fixed comparison. Small product copy remains the main legibility risk.

## Round 4 · Generated scenes, blind review and real rejection

With D and the new editor held fixed, the original image prompt sent the later shot list to the still model. That produced three hands for CMO and invented lettering in the Cal.com opening. The production reviewer flagged 12 samples across Cal’s first two beats. This version won 5/6 (2.58 to 3.04). Sending just the first scene won 5/6 (2.62 to 3.12). All three passed review but CMO’s title sat across the face.

Kept one physical gesture, overhead or over a shoulder, with quiet space for overlays. The prompt uses the opening scene and the first spoken sentence. Later instructions and business names had encouraged simulated UI and stray text. Real product sections carry the product claims. The first pass won 6/6 (2.46 to 3.33). A separate masked reader preferred the new Cal and NMKR cuts but picked the old CMO cut because the dinner setup delays the product. The CMO title still says less about budget control than the original.

### What the production check caught

The configured Gemini 3.6 Flash request failed under the required Vertex route. Gemini 3.8 Flash on the permitted route rejected the nested array limit even after bounding the reuse integer. Enforcing the 96-frame ceiling locally fixed the request shape. With default reasoning, all three responses then truncated near the 4,096-token limit after 26 to 29 seconds. Low reasoning returned complete first-pass verdicts in 5.2 to 8.1 seconds. Kept the timeout, output budget, no automatic retry, exact sample IDs, donor bounds and fail-closed review.

CMO and Cal passed. NMKR’s first checkout hold failed on beats 8 to 10, with 17 defect flags and no suggested replacement. The fallback would have cycled to the opening billfold. A failing test reproduced that swap. Replayed the saved flags only after matching the original master SHA-256 `d80acbf519e5fe245a2c693f584c7572c71ecd9312188050f14262ea2194c78e`. Recut just those motion spans on the same checkout image. A fresh production review of the changed master passed in 6.8 seconds. There is still only one repair attempt.

Reran both blind orders for that changed pair. NMKR still won twice, scoring 3.12 versus 2.50, down from 3.38 before repair. The final table uses the repaired pair. The dense scan still found the screen visually static and could not see the backend handoff. Motion can preserve context but cannot supply missing evidence. None of these three cuts reached a 4/5 average. The strongest remaining opportunity is a second authentic product state at the payoff.

## Spend and checks

The lab used high reasoning effort for the original short scripts. The v37 single-pass writer now requests low effort for these scripts. A mocked integration test covers the change. We did not regenerate the scripts or rerun the comparisons, so the scores and charges in this report describe the original run.

| Work                       | Billed calls | HTTP 400 |         USD |
| -------------------------- | -----------: | -------: | ----------: |
| Narration and copy         |           20 |        0 | 0.319286868 |
| Blind script comparisons   |           24 |        1 | 0.127757850 |
| All-frame scans            |           34 |        0 | 0.623585325 |
| Blind render comparisons   |           32 |        0 | 0.338931450 |
| Opening photos             |           12 |        0 | 0.180000000 |
| Production reviewer trials |           13 |        6 | 0.161079600 |
| Total                      |          135 |        7 | 1.750641093 |

Summed the Gateway cost fields as decimals, including discarded variants and truncated responses. Seven rejected requests returned HTTP 400 before generation and had no cost field. The 12 photos cost $0.015 each. Across the same three briefs the two-pass baseline cost $0.032018216 for writing, versus $0.067112600 for D. This is a measured cost increase per original. No paid video calls. [Per-request records](reels-wave2/costs.csv) omit credentials and generation IDs.

| Local plan eval | Run                                    | Passed | Regressed | Fixed | Flaky | Failing |
| --------------- | -------------------------------------- | ------ | --------- | ----- | ----- | ------- |
| Clean control   | `01a271a0-50cb-757a-88f3-c73469aa4be9` | 0/1    | 0         | 0     | 0     | 1       |
| Wave 2 writer   | `01a27193-36b0-77b0-b9ef-febed1114e76` | 0/1    | 0         | 0     | 0     | 1       |

The local ChatGPT plan run used `pnpm evals:local --plan --cases cmo-month-cal-com --cuso-version cmo-v37` with real Jev disabled. Both runs cost $0. Each produced the LinkedIn draft, left the Google Ads piece unfinished and returned no month review. All five check results matched. The fixture contains no short video. Its failure remains open and separate from the render comparisons.
