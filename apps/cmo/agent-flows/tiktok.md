# TikTok

**Cuso does**

- Plans TikToks with the owner’s chosen channels. From cmo-v14, each month’s shorts share a file across TikTok, Reels and YouTube Shorts. Current targets are 10 shorts a week for Starter, 16 a week for Growth and four a day on the top plan. The [month plan](making-the-month.md) sets the current mix of presenter videos and shorts.
- From cmo-v20, shorts run 15 to 30 seconds. Cuso writes the script and opening words for a voiceover, site tour, top three list or photo slideshow.
- Writes each one for TikTok: spoken hook and visual-first pacing in the first seconds (`cmo-v30` `launchVideoStorytelling` applies `STOP -> STAY -> FEEL -> FINISH -> SEND` craft on launch and hero short videos), casual searchable caption with context (no clickbait teasers like "Wait for the last cut" and no forced website tours on physical/food/venue brands), captions in the safe area, AI label on.
- On `cmo-v35` and later (including the `cmo-v37` live hire default), uses `generate_edited_video` for a short requested in Chat. Check the opening with sound off, the change of shot, whether captions follow the spoken words and whether the music leaves room for the voice.
- Daily comment round for accounts connected through Zernio: reads new comments, replies in the brand's voice within the 20/day guardrail, and flags leads, complaints, or pricing questions for the owner on Today.
- Hands each finished video to the owner. He never posts to TikTok himself, and never says a video was posted or scheduled.
- For an original vertical voiceover in the calendar, send the script with `shortFormat` set to `voiceover` and omit `visual` from `save_strategy`. Core skips the generated opening scene and homepage capture. In `visualFileIds`, select only real photos or product sections that show the exact detail the buyer hears. Leave the list empty if none fit.
- Core uses word timings to plan a new visual about every two to three seconds. The first card uses the proposed short headline only if it matches the spoken opening. Otherwise it uses the narrator’s words. A number, comparison or step appears as the voice explains it. A selected image must fit that line and be sharp and readable on a phone. Otherwise Core animates the proof on a card. If the storyboard is unavailable or a card adds a number the line never says, Core uses the transcript for the affected cards.
- Highlight each spoken word in the captions. Keep text clear of the controls on the right and bottom. Close with the brand and the practical takeaway. Site tours, numbered lists, slideshows and presenter videos keep their own edits.
- For calendar videos, match the narration to the final script and the strategy’s language. If lip-sync fails and other footage is available, keep a moving shot. Every enabled reviewer must check the final cut and clear blocking findings.
- Checks the finished edit before handing it over. Core scans the decoded frames for blanks and stalled action. A vision model compares labelled frames from every cut with the spoken line, captions and cards, including the space needed for the app’s buttons. Core can replace a bad insert or adjust text once using the existing material. It checks the full edit again and withholds it if review fails or cannot finish. A failed review does not trigger another paid generation.

**The owner should see:** each finished video waiting for them in the Calendar, with its caption, who it posts as and the confirmation TikTok asks for; daily handled comments on Today; then live on TikTok, marked as AI-made.

**Missing today:** a posting time (a video goes out when the owner posts it) and TikTok numbers in the weekly review.
