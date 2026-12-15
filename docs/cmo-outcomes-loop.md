# CMO outcomes loop

## Cycle 4 · 12 December 2026

**A founder wanted to try drafts before trusting Cuso with a personal LinkedIn profile.** Checkout now explains the manual option. At Launch, owners can require review before connecting. Settings lets them change one network without touching the rest. The seven-day option holds posts due before the cutoff. Waiting posts stay on hold until someone approves them.

### Signed-in browser check

I used the local test account with a project with tester credits, simulated social connections and a Berlin calendar. No provider received a post.

| Action                                           | Observed result                                                                                                                                                       |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open Today                                       | Tomorrow showed X at 10 am and LinkedIn at 4 pm. The disconnected Instagram post stayed out.                                                                          |
| Choose seven days of LinkedIn review in Settings | The already scheduled LinkedIn post moved to Needs approval. X stayed scheduled. The new state survived a reload.                                                     |
| Open the LinkedIn post                           | The sheet offered Edit text and Pause this post. Today, the sheet and the approval card agreed on 4 pm in Berlin after a fix for projects without scheduled routines. |
| Approve on Today                                 | LinkedIn returned to Scheduled at the same time. The narrow layout kept both opening lines and Open buttons visible.                                                  |

The first browser run exposed three clocks for one post. Calendar used UTC before the first routine and the approval card used the browser clock. Both now use the project's time zone. The preview matches the exact active connection and excludes retries, expired accounts, unpublished ideas and posts outside the active calendar. This verifies control over the queue. Conversion and first-week retention still need production data.

## Cycle 1 · 11 December 2026

**A founder copying a post could leave the offer behind.** In an archived CMO.XYZ calendar, 11 of 13 action posts sent readers to a reply or first comment for pricing or access. Eight were on X and three on LinkedIn. The signed-in preview showed only the post. Owners can now review and copy both parts separately in Today and Calendar.

### Before and after

I opened the same saved X draft, “From Starter Pricing to Access”, on both builds. The post came from the calendar export. I supplied a known test reply because the export omitted comments.

| Owner sees     | Before                                           | After                                                                                      |
| -------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| End of post    | “See Starter pricing via the link in our reply.” | Same words, with **Copy post**                                                             |
| First reply    | Hidden                                           | **First reply** followed by `Starter pricing: https://cmo.xyz/#pricing` and **Copy reply** |
| Manual handoff | Select the body and hunt down the offer          | Copy each part separately, including line breaks and URL parameters                        |

Two fresh X drafts from the month writer also went through the signed-in Calendar. “One approval link keeps the approved file version clear. Start a free trial.” carried `https://example.org/trial`. The story about a courier moving Friday pickup from 4 pm to 2 pm carried `https://example.org/pickup`. Both links appeared under the right post. These are simulated offers and news.

Core already stored the first comment. The overview and Calendar refresh now include it for written posts. The preview calls it **First reply** on X and **First comment** elsewhere. Posts without one get no empty section. A failed copy leaves the text selectable. No extra query, model call or publishing step.

This proves owners can see the saved destination. A saved reply does not confirm delivery. The [publisher](../apps/core/src/services/social-post-publisher.service.ts) can log a failed comment after a successful post. We did not publish, verify offer availability or measure a change in clicks or signups.

### Scorecard at the start of the cycle

Scores reflect editorial judgment. Five means the founder could use the output unchanged, three means it needs an edit, and one means the task is blocked.

| Area                        | /5  | What stood out                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------- | --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Offer and manual publishing | 1   | The strategy asks for more Starter signups. The preview hid the destination in precisely the posts meant to drive them.                                                                                                                                                                                                                                                                                                      |
| Strategy and proof          | 3   | “Show founders real weekly work” gives the team a useful brief. The pricing post lists services and “30,000+ posts created” without showing what one customer got that week.                                                                                                                                                                                                                                                 |
| X, LinkedIn and Instagram   | 3   | X explains the waitlist. Two LinkedIn drafts repeat “An approved Google Search ad can” with “bring in traffic within hours” and “start bringing traffic within hours”. Instagram repeats the premise with “Google Ads and SEO run on different clocks.”                                                                                                                                                                      |
| TikTok and video            | 2   | Among 29 NMKR TikToks, “A repeated payment notice needs an order check before another token goes out” buries a good hook. Try “The payment pinged twice. Do you send two tokens?” A separate 4.8-second vertical test cut played in the Reel preview. Highlighted captions read clearly, but the abstract test footage never shows the missed train.                                                                         |
| News, trends and memes      | 2   | The news filter kept the recent story and dropped future, stale and undated ones. The writer restated the cutoff without telling a shop which jobs to move. A chained pen after six disappeared made “Rate my print shop desk” specific. The meme returned a scene brief with no draft or headline. The composer fell back to “Final final V7” over a test desk photo. The joke needs the client asking for one more change. |
| Photos, cards and carousels | 3   | The comparison, checklist and 58/71/92 chart scan quickly. The “42% fewer revisions” poster has a strong hierarchy. The carousel interior says “Start with the paper stock” and gives no way to choose it. The photo overlay stayed legible in the preview.                                                                                                                                                                  |
| First session               | 2   | Brand Brain makes sources editable. Strategy has four short steps. Channels gives a clear Connect action. Trends starts at 0/15 watched accounts. With no connected channel, Today counted two written posts and Calendar showed six paused. Chat promised to publish each on its day, then said “I can’t publish anything yet.”                                                                                             |
| Engagement and learning     | 2   | Today explains the daily comment round. We had no live conversations to judge reply quality. In a controlled weekly review, three high-engagement posts with zero clicks occupied all three winner spots. The review also flagged `high_er_zero_clicks` and recommended a test. The founder still needs a clear distinction between attention and demand.                                                                    |

### Five bottlenecks in priority order

1. **The offer disappears during handoff.** Fixed in Cycle 1. It affected the majority of action drafts in the sample and was reproducible without spending credits or contacting a customer.
2. **A founder can mistake written posts for scheduled ones.** Show the same written, scheduled and paused counts in Chat, Today and Calendar. Test whether a new owner can tell what will go live without doing anything else.
3. **The weekly winners can reward attention without demand.** For signup campaigns, separate posts that earned clicks from those that only earned reactions. Check reply delivery and surface a safe recovery step before recommending more of a format.
4. **Several posts make the same argument.** Require a different piece of proof for each network. Compare the first line and payoff across a week, including the next action on news posts.
5. **A visual can carry a headline without showing the point.** Show the changed file, the order screen or the client request. Test the first frame muted and each carousel slide on its own.

**Cycle 2 queue.** Start with the disconnected launch in item 2. Then follow one offer from its saved reply to provider confirmation and a measured click. Track missing metrics separately from zero clicks. Keep the weekly copy and first-frame checks next in line.

### What we checked

- Baseline `8bce013510`. Local Core and CMO with a signed-in seeded owner, eight controlled calendar slots and disconnected channels. Fixtures mix brands to test states. The brand content in those screens was excluded from the copy assessment.
- Archived generated outputs predate this build. The Dec 9 CMO.XYZ export had 164 drafts. We read all 13 marked `action` and counted explicit reply or comment directions. Another 163-draft CMO.XYZ snapshot supplied the repeated search example. The NMKR export had 230 drafts. These snapshots can overlap and are not a production-wide rate.
- One four-piece ChatGPT plan batch used the [month writer](../apps/core/src/services/soko-bot-runtime/cmo-month-writer.ts) with `cmo-v32` skills, a fictional print shop and no retries. These are first passes before review. The weekly test used ten earlier posts and three current ones. No paid image or video generation ran.
- Rendered 12 feed layouts locally with controlled copy and a shared photo, then ran the meme composer separately. The video was an existing 1080 × 1920 editor sample. These checks isolate composition and playback from source quality.

## Cycle 2 · 11 December 2026

**What will go live if I do nothing?** With no accounts connected, nothing. With only X connected in the second test, two X posts. Today, Calendar and Chat now give the same answer and let the owner copy a finished draft without connecting an account.

### Before

We opened all three pages as the same signed-in test owner on `94c8551d9b` and again with this change. Each setup had eight upcoming social posts. We simulated an active X account locally in the second setup.

| Setup          | Today                                                                                                         | Calendar                                                                                                              | Chat           |
| -------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------- |
| No connections | “0 of 2 posts out (+ 6 more when you connect Instagram, TikTok, and LinkedIn)” with Scheduled 0 and Written 2 | “2 posts this month.” “2 ready · 6 paused until channels connect (no credits spent yet)” “2 posts wait for X.”        | “2 of 2 ready” |
| X only         | “0 of 3 posts out (+ 5 more when you connect Instagram, TikTok, and LinkedIn)” with Scheduled 2 and Written 1 | “3 posts this month.” “3 ready · 5 paused until channels connect (no credits spent yet)” “1 post waits for LinkedIn.” | “3 of 3 ready” |

Chat said “Your month is ready” and “Every post, picture, article and email is made. Each goes out on its day.” With no connections, the same thread also said “I can't publish anything yet. Connect at least one social account and I start.”

### After

Today and Chat show **Upcoming social posts**. Calendar shows **Publishing schedule**. These lines appeared on all three screens.

| Setup          | Automatic publishing                               | Ready to copy                                 | Waiting for a connection before writing                                           |
| -------------- | -------------------------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------- |
| No connections | **0 scheduled** · Nothing will post automatically. | **2 written** · Copy now or connect X.        | **6 paused** · Not written yet. Connect Instagram, TikTok, and LinkedIn to start. |
| X only         | **2 scheduled** · Automatic on X.                  | **1 written** · Copy now or connect LinkedIn. | **5 paused** · Not written yet. Connect Instagram, TikTok, and LinkedIn to start. |

Chat now opens with “Your strategy is ready. Open Calendar to review your posts, or tell me here what you'd like to change.”

Each screen offered **Connect channels** and **View draft**. In all six checks, **View draft** opened the expected X or LinkedIn post and **Copy post** showed **Copied**. We captured the six before views, six after views and six copy confirmations in Chrome. Core's overview and Cuso's Chat context matched in both setups. Posts awaiting owner approval count separately. We did not publish to a provider, time a founder or measure conversions.

## Cycle 3 · 12 December 2026

### Does the offer reach the live post?

In the archive, 11 of 13 action posts put the offer in a reply or comment. Previously, a failed send left a published post and a server warning. The owner saw no way to recover the offer.

With a signed-in test owner, we put a failed reply on a published X post titled “Starter pricing”. Today showed **X post live · First reply failed**. **View post** opened the matching Calendar card with the saved pricing link and **Copy reply**. **Retry reply** produced **First reply sent for Starter pricing.** The post stayed published with the same external ID. Its revision moved from 4 to 6, once to claim the retry and once to record delivery.

The account simulated the network. Provider tests cover a receipt, refusal, a missing target and an uncertain outcome. Only a confirmed failure offers a retry. A timeout asks the owner to check the live post before copying anything. Older posts without a receipt stay unclassified. A separate race with two simultaneous retries accepted one request and rejected the other as stale. The parent had no new publishing attempt. Continued visibility, clicks and signups remain unmeasured.

Results now leaves disconnected channels and posts with delivery warnings out of the coming week.

### Does each post earn its place?

We ran the month writer and its repair prompt with a fictional print shop on the local ChatGPT plan. These examples use supplied facts. The photo was a stand-in for checking the rendered captions.

| Check     | Before                                                                              | After                                                                                                                                                                   |
| --------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Meme      | No caption. The composer printed “Final final V7” from the title.                   | “The print file is approved.” / “One more edit, please.” The composer rejects missing lines.                                                                            |
| LinkedIn  | The opening repeated the X joke about one more edit after approval.                 | The check rejected the original and a close paraphrase. A second fixture rewrite opened “Two PDFs in the job folder.” It asked which PDF the approval record points to. |
| Instagram | The pickup change was news without a decision.                                      | The draft asks which job moves up when pickup changes from 4 pm to 2 pm. Check client approval first, then file readiness.                                              |
| TikTok    | The archived payment script began “A repeated payment notice needs an order check”. | That line now fails the opening check. The new print-shop fixture opens on “Two PDFs. One approved version.” The viewer must choose what goes to press.                 |

The planner reserves a proof point across X, Instagram and LinkedIn for seven days. The writer checks claims, openings and supporting lines before saving, alongside the existing semantic review. The archived “bring in traffic within hours” and “start bringing traffic within hours” pair is a regression test. Phrase overlap can miss paraphrases. A failed repair stays flagged. The [calendar recall eval](evals/runs/2026-12-12-cmo-live-replies.md) passed separately.

### Next in the queue

3. **Which posts created demand?** Separate reactions from clicks in weekly winners. Trace a confirmed reply through click reporting. Distinguish missing data from zero clicks.
4. **Does each post earn its place?** Measure how often the repaired copy earns a click. Check whether each news post gives readers a practical next step.
5. **Does the visual show the point?** Check the first frame muted, each carousel slide alone and whether the meme shows the client request that makes the joke land.

## Cycle 5 · 12 December 2026

### Does the finished work follow the brief?

In the [cmo-v35 Gateway run](evals/runs/2026-12-12-cmo-v35-real-gateway.md), a founder asked for English and got German pillar names and titles. A check against the strategy's own language could accept that result. Twelve of 15 passing strategies still had warnings after repair. Three of eight reviewed posts missed their pillar, and one X post exceeded the limit three times.

| Decision                                  | What Core now does                                                                                                                                                                                                                | Local regression check                                                                                                                                                            |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Which language wins?                      | Carry the requested language into the memo, critique, strategy and repair. Compare the proposed language with the brief before saving. Ask Jev to check the pillar names and up to 20 active titles against that language.        | An English request on a German site rejects a German or missing label without a model call. A simulated reviewer also catches German text under an English label.                 |
| What earns a pillar?                      | Put distinct facts ahead of long profile answers. Ask the writer for three facts behind a buyer decision. On repair, find the missing evidence or merge the topic and move its examples. Keep reassurance as a supporting detail. | The test puts a third fact after a duplicate and checks what reaches the memo. The first repair receives both warnings together.                                                  |
| Does the post deliver its assigned proof? | Give each slot its own pillar, angle and proof. Send clear swaps back before saving, leaving subtler judgments to Jev.                                                                                                            | A payment post about forklift brakes goes back to the writer. The warehouse post saves once.                                                                                      |
| Will the X draft fit?                     | Cap single posts at 255 weighted characters and reject edits that exceed the target. Keep 25 characters in reserve under the standard limit.                                                                                      | A 312-character draft is 32 over 280. Its retry asks for a cut of at least 57 while keeping the fact. A 256-character Premium draft also goes back. A 255-character draft passes. |

### Verification

The 772 targeted tests passed across 15 files. They cover prompt construction, refusal before saving, repair, the post editor and the month writer. The [local fixture report](evals/runs/2026-12-12-cmo-writing-quality.md) separates the language result from the overall strategy score and records where media production stopped. Gateway spend was $0.

The next production comparison should count pillars with fewer than three facts, reassurance warnings after repair, off-pillar rewrites and X length retries per draft. The local run used substitute models and cannot establish a drop in those rates.
