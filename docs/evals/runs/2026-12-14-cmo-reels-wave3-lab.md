# Wave 3 short video lab, 14 December 2026

The largest change was giving each cut its own job. The control already made 12 cuts in 24 seconds for NMKR.io. It had only two pictures to cut between. A hand holding blank paper came back six times, including during the calculation.

With a storyboard tied to spoken words, the blind judge chose the new visuals in **5 of 6** trials and the new scripts in **4 of 6**. NMKR.io gained the most visually. Its original script still scored a point higher on average. Total Gateway spend was **$0.8370088275** across 95 requests.

## What ran

- Started with main at `0e9920e53d`. This is a controlled reproduction of the reported failure. The live 22.7s customer video was described in the brief. No access to that job, production metrics or owner workspace was required.
- Used the same three briefs, brand profiles, available images and facts in every round. Used the Core workbench profiles for NMKR.io and CMO.xyz and the Cal.com eval fixture. Chose one workflow per network and constrained each brief to voiceover. The numbers in the supply example are hypothetical. The routing threshold is an example configuration.
- Ran the real cmo-v37 writer prompts, structured output and short parser on Gateway with `openai/gpt-6.2-sol` at low effort. This is a script-to-master lab with controlled file selection and stored site captures. It bypasses account scheduling, storage, music and provider callbacks. The control also generated three real stills with `bfl/flux-3.1-image`. The new path uses the available section crops or no images. No video generation API was used.
- Used macOS Samantha at 130 words per minute by sentence, local MLX Whisper large-v3-turbo, script spelling and measured sentence timings where recognition could not be reconciled. For the final three narrations that fallback covered one sentence each on NMKR.io and Cal.com. To sample 20s consistently, FFmpeg slowed clips shorter than 20.6s and scaled their word timings. Factors were 0.735 and 0.880 for the two CMO.xyz versions and 0.918 for the Cal.com control. This influences pace.
- The editor rendered real 1080x1920, 30 fps MP4s. The old cut and first two experiments were saved at the review boundary before a paid verdict. Subsequent rounds ran the production visual gate with Gemini. Reviewed keyframes at 0.5, 2.5, 5, 8, 11, 14, 17 and 20 seconds, plus the closing frame. Inspected every decoded frame of the controls and finalists in 30-column thumbnail strips for transitions and blanks. Used larger frames for copy. The gate separately checks labelled samples across every beat, including title, number reveals, captions and close. It does not send every 30 fps frame to a model.
- Local comparison sheet `/tmp/reels-wave3-compare.png`. Read each nine-frame panel left to right, top to bottom. Main is on the left. Final movies are in `/tmp/reels-wave3/checked/{nmkr,cmo,cal}/master.mp4`. Captures stay outside git.

## What changed through the renders

| Round   | What the render showed                                                                                                                                                                   | Decision                                                                                                                                                               |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Control | A physical metaphor and tiny site text replaced the proof. The heading could make a different promise. The caption box and final logo looked separate from the edit.                     | Remove the required stock scene and homepage from the automatic vertical voiceover path.                                                                               |
| 1       | The first full-frame titles were easier to read. Repeated point layouts still looked static. Some cards ended halfway through a question.                                                | Keep the type hierarchy. Add a way to assign a real shot to a particular line.                                                                                         |
| 2       | More varied layouts helped. “Launch posts can’t wait” still said little, and the company-size picker came at the wrong time.                                                             | Give the director the exact spoken fragments and candidate pixels.                                                                                                     |
| 3       | The numbers arrived with the voice. A split first sentence left “Post approval doesn't” hanging on screen.                                                                               | Check the full opening before selecting the hook.                                                                                                                      |
| 4       | Complete openings fixed the fragment. New visuals won 5/6 blind picks but scripts won only 1/6. Repeating the headline and writing in clipped statements made the copy sound mechanical. | Have the writer pair the first line with the buyer consequence. Keep an independent check on that pairing.                                                             |
| 5       | The new scripts won 4/6. The director rejected “Ad spend can wait” over a line about unfinished launch posts. The gate still missed a second 5,000 labelled “uncommitted members”.       | Use the spoken phrase if the label lacks support in that line. Give comparison options equal emphasis so the second item never looks like an automatic recommendation. |
| 6       | The revised supply proof won both orders. Overall visual picks were 4/6. The weekly plan appeared for only 1.15s and the routing form vanished before the question ended.                | Supply beat durations. Permit a product view to continue through one adjacent beat with a new heading. A photo gets one beat.                                          |
| 7       | The plan stayed on screen for 3.64s. The form stayed for 4.41s and distribution for 3.14s. Visual picks rose to 5/6. A long word nearly touched its panel border.                        | Keep the longer product shots. Measure text inside the panel padding and recheck the masters.                                                                          |

## Frame observations

| Brief           | Main                                                                                                                                              | Wave 3                                                                                                                                                                                                                             |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NMKR.io, Shorts | A blank slip at 0.5, 5, 8, 11 and 14s. The site at 17 and 20s gives no reason to choose a quantity.                                               | The title addresses supply. The first number appears around 2.8s, 100 buyers at 12.3s and 200 NFTs at 17s. At 17.8s the card now says “not 5,000.” The last action is to set supply by commitments.                                |
| CMO.xyz, Reels  | The same electronics repair scene lasted 5.79s. The real weekly plan helped. The dense approval copy was difficult to scan.                       | Release bug at 2.5s, actual weekly plan at 8s, approve posts at 11s, paid vs organic choice at 14s and approval required at 20s. The small calendar labels are secondary. The approval gate itself still lacks a close-up.         |
| Cal.com, TikTok | A folder handoff lasted 4.45s. Round robin appeared during enterprise routing. A homepage took over just as the narration explained distribution. | At 5s, the longer transcript keeps the threshold qualification. The company-size menu is visible at 8s. At 11 and 14s the steps explain routing. At 17s the matching team list is visible. The 20s comparison covers reassignment. |

All three final MP4s passed a fresh production review. The blind trials preceded the final padding check. NMKR.io and CMO.xyz were byte-identical on re-render. The Cal.com comparison at 20s now fits “reassignment” with room on both sides. That typography adjustment was verified on the decoded frames, without rerunning the preference test.

| Brief   | Main master        | Final master       | Voice beats | Longest beat | Final gate samples | Reviews |
| ------- | ------------------ | ------------------ | ----------- | ------------ | ------------------ | ------- |
| NMKR.io | 23.80s, 714 frames | 23.63s, 709 frames | 12          | 2.74s        | 68                 | 1       |
| CMO.xyz | 21.60s, 648 frames | 21.83s, 655 frames | 10          | 2.87s        | 59                 | 1       |
| Cal.com | 21.70s, 651 frames | 23.07s, 692 frames | 11          | 2.72s        | 66                 | 1       |

The motion is an eased 3% push or pull and direct cuts. The active caption word starts at 106% and settles over 110ms. Text and focused crops occupy the area above the captions. Essential content stays within the shared 1080p safe rectangle from x120 to 900 and y240 to 1260 in the inspected frames. This is a conservative shared layout. Native apps can move their controls.

## Blind comparison

The same Gemini 3.8 Flash judge saw anonymous X and Y, with randomized first order and then the reverse. Each call got the brief and proof. Script trials included the displayed opening and narration. Visual trials added cut times, caption groups, the eight fixed samples and a sheet covering each second. The order swap tests position bias. It is one judge on three briefs, without audio or measured audience response.

Digits are four scores from 1 to 5, in order. Each cell gives Main / New and the chosen cut in parentheses. The last column averages totals out of 20 across both orders. Script dimensions are hook, proof, spoken copy and payoff.

| Brief   | Main first, M / N        | New first, M / N        | Mean Main / New |
| ------- | ------------------------ | ----------------------- | --------------- |
| NMKR.io | 4 4 4 4 / 3 3 3 3 (Main) | 4 4 3 3 / 4 4 4 4 (New) | 15.0 / 14.0     |
| CMO.xyz | 4 4 4 5 / 3 4 3 3 (Main) | 3 3 3 3 / 4 4 4 4 (New) | 14.5 / 14.5     |
| Cal.com | 4 3 3 4 / 4 4 4 4 (New)  | 3 3 3 3 / 4 4 4 4 (New) | 13.0 / 16.0     |

Visual dimensions are hook, shot-to-line fit, legibility and pace.

| Brief   | Main first, M / N        | New first, M / N        | Mean Main / New |
| ------- | ------------------------ | ----------------------- | --------------- |
| NMKR.io | 3 2 3 2 / 4 4 4 4 (New)  | 2 2 3 2 / 3 4 4 3 (New) | 9.5 / 15.0      |
| CMO.xyz | 3 3 3 3 / 3 2 3 3 (Main) | 2 2 3 2 / 3 3 4 3 (New) | 10.5 / 12.0     |
| Cal.com | 3 2 3 3 / 3 4 4 3 (New)  | 2 2 3 2 / 3 4 4 3 (New) | 10.0 / 14.0     |

The final product comparison reused the unchanged NMKR.io movie and its two trials. The two product movies used fresh storyboards against identical scripts and narration. The CMO.xyz split is material. One order preferred longer views of the real approval information on main. The new calendar crop still cannot demonstrate that entire workflow. For the supply script, one order preferred presenting the arithmetic before the question. Templates and the synthetic voice remain limitations.

## Displayed hooks and verbatim narration

### NMKR.io

**Main** · Share payment options first

> You set supply from Discord, then wonder who’ll actually buy. Say you have 5,000 members and 100 buyers commit to two NFTs each. That’s 200 committed, not 5,000 sold. Before locking supply, tell buyers our checkout takes credit cards or ADA, then ask each one, “How many will you buy?” Add up the quantities they commit to.

**Wave 3** · Supply Outruns Commitments

> Minted for every Discord member? Imagine you have 5,000 members. Before locking supply, ask each buyer: “How many will you commit to if you can pay by card?” Our checkout supports cards. Say 100 buyers commit to two NFTs each. That’s 200 NFTs spoken for, not 5,000. Set supply using committed quantities, not headcount.

### CMO.xyz

**Main** · Keep the budget parked

> Launch posts slip when bugs pile up and you're still the one writing every caption. We use your site to prepare a week of posts and short videos in one place. You can approve the launch posts and get back to the fix, while any ad spend waits for a separate yes from you.

**Wave 3** · Launch posts still aren’t ready.

> Launch posts still aren’t ready. You’re fixing a release bug. Cuso’s already prepared the week’s social posts and short videos from your site. They’re in one place. Approve the posts for launch week. Still deciding whether to pay to promote the release? Leave that decision open. We don’t spend on ads without your approval.

### Cal.com

**Main** · Size first, then availability

> Wrong rep got the demo, so now you’re asking someone else to take it. On our Teams plan, ask “How many people work at your company?” If 500+ needs an enterprise specialist, route that answer to Enterprise before they book. If any rep on the team can take the demo, use round robin to share bookings.

**Wave 3** · Avoid the demo handoff

> Wrong rep got the demo? Say your enterprise specialists handle companies with 500 or more employees. On our routing form, ask: “How many people work at your company?” Send 500+ to the enterprise team. That happens before booking. If any teammate can take the demo, use round robin. It shares bookings without you reassigning the call.

## Backlog and rollout

The old `cmoSlotAction` started a scene job and waited for its result before the short. Preparation could also wait for a homepage. For 16 distinct original vertical voiceovers, the new path removes 16 scene jobs and up to 16 homepage captures. Cross-posts reuse the original. The replacement is one storyboard call with an 18s timeout, no model retry and a transcript fallback, then one offline Chromium batch per render attempt. A failed beat gets one targeted repair before another master review. Software painting kept 10 cold browser batches identical. Two independent local 6s renders produced matching SHA-256 hashes.

The 25-slot picker shares a project limit of 12 active jobs for this path. Settlement is intentionally limited to one at a time per process after earlier memory pressure. A busy worker can retain a callback and return 503 for retry after 10s. Completion can advance production again. The 5-minute media sweep and 10-minute production sweep provide recovery. Kept those limits intact. No live traces were available to attribute the reported 1/16 completion count or prove a latency gain. Measure admission wait, provider latency and settlement wait separately after rollout.

New automatic CMO 9:16 voiceovers opt in. Already prepared jobs, standalone Studio edits, explicit site tours and alternate shapes keep their own source rules. A rollback should allow outstanding storyboard jobs to settle first because some have no legacy picture.

## Cost and independent smoke

Gateway receipt totals in USD include discarded drafts, a draft hook helper, the unused storyboard preview, control stills, reviews and both orders of every comparison.

| Work                       | Requests | USD              |
| -------------------------- | -------- | ---------------- |
| Writing and hook proposals | 16       | 0.1601127        |
| Control stills             | 3        | 0.045            |
| Storyboards                | 20       | 0.084589725      |
| Master reviews             | 20       | 0.2172841275     |
| Blind comparisons          | 36       | 0.330022275      |
| **Total**                  | **95**   | **0.8370088275** |

The separate local ChatGPT-plan smoke on `cmo-month-cal-com` with cmo-v37 passed 0/1, unchanged from the prior control. One social draft was written, one of two planned pieces was ready and Jev did not review the month. The case covers month production and does not render a Short. Run `01a27391-e69d-770c-90ef-9086c7c314da`, $0.00.
