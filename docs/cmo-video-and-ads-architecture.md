# Commercial films and short videos

A short makes one point quickly. A commercial follows one person through a problem the product can solve. Both finish as private, AI-labelled video assets for review. Making one never buys an ad placement or authorizes publication.

## What needed work

The plain video route sends one prompt or one still to one model. It has no concept of a cut. The presenter path can buy a five-second opening and a cutout. Shorts already have word timings, real pictures, website captures and an end card. The old edit kept a hook up for three seconds, divided long lines evenly, could repeat the same pan, and mixed the score at a fixed gain. A successful encode said little about a viewer's ability to follow it.

Keep the Studio job, project access checks, private store, submission and settlement leases, delivery debit and webhook reconciliation. Keep the model catalog for its verified prices and typed payloads. Use the existing voice, caption, site and brand helpers. The missing parts are a story, a frame timeline independent of the source takes, and a record of each purchase and review. A failed commercial must never fall back to delivering one unedited clip.

## The short edit

Start with the unfinished job. For example, show a pile of tapes and ask "Can you hear her laugh?" Give the viewer the answer in a real product moment. Show the restoration control, let the recording play, then invite the viewer to restore a tape. The gag or discovery needs room to land. A talking presenter speaks for the brand. A fictional buyer cannot give a testimonial.

- In `talking-video-scripts.service.ts` and CMO's writer, put the question or visible consequence in the first breath. A hook label has a two-second window. A short targets a first cut around 1.6 seconds and breaks longer sections near clauses, up to 2.6 seconds per view. Alternate a push with a pan, a person with a real page, or a wide shot with a detail. Preserve the last consonant when stitching dozens of clips by keeping the audio clock continuous.
- A site tour skips the generated opener. Other CMO short openers can stage the situation with a still. Keep selected brand photos and logos in the edit. An image model can easily turn a product label into nonsense. If neither a capture nor a picture survives, stop. Keep the existing presenter consent checks.
- Use the voice recording's timings where available. Group one to three words, emphasize the active word using a high-contrast accent and keep text over busy UI on an opaque box. The 1080 by 1920 layout reserves x 120 to 900 and y 240 to 1260 for type. This leaves room for platform controls. Check the destination app with its own title, buttons, caption length and device scaling. Voice timing fallback on a short is an approximation.
- A 4:1 sidechain compressor lowers the bed as the voice crosses 0.025, with 10 ms attack and 240 ms release. Loop the music inside the bounded mix. Target -14 LUFS on shorts. Decode the result before accepting it. A successful encode alone can conceal a missing audio stream, silence or a truncated tail.

## The commercial edit

The method comes from the launch-film workflow. The Bell's 44-second cut bought 49 seconds across eight sources. Reusing two parts of one performance preserved identity. A real approval interface and a precisely timed sound made the product's role understandable. Use the method with a different story each time.

1. **Decide what changes.** Combine the prompt, product, angle and CTA with Studio's approved copy, Brand Brain, design and memory. The writer chooses a person, unfinished job, obstacle, concrete result and recurring motif. It supplies a short verbatim proof line, shot actions, language, palette direction, score and narration. Validate the structure, testimony rules, proof and numbers before ordering footage. Text matching cannot establish that a claim is true. Check the product and the claim in review.
2. **Build the cut.** Set 24 fps and the output shape first. Keep source in-points separate from output frames. Render a private silent timing MP4 with action cards and the actual product plates before buying the voice or motion. The same timeline drives the master. Use ElevenLabs and word alignment to check that the read leaves space for the payoff. Stop on missing timing or an overrun. The preview is an internal artifact. It does not introduce a manual approval step.
3. **Shoot the hardest action first.** H3 Max makes one five-second performance. Reuse disjoint ranges for the opening and reaction. H3 Max Turbo makes isolated inserts with no person. The final H3 Max image-to-video shot starts from the accepted hero at 1.5 seconds. Never chain from the last unrelated insert. Repeat lighting, wardrobe, location and motif. Only the fictional hero reference goes back into the video generator.
4. **Inspect each take.** Decode at 24 fps. Reject a short take, the wrong shape, more than five blank frames, a freeze longer than two seconds or too little motion. Compare ten samples at two per second against the action and, on payoff, the hero. A rejected shot gets one specific correction. Allow one extra take across the whole film. Keep its cost even if it was discarded. Store accepted clips, the anchor, review sheets, prompts, provider IDs, issues and token counts privately. A failed review never promotes the raw clip.
5. **Finish locally.** Show real project images or the captured page with type, pan or zoom, proof and a logo or brand name. Split the first screen into two overlapping views so the page fills the space between the label and the captions. This shows the site as captured. It cannot demonstrate an authenticated interaction without owner-supplied images. Ignore generated dialogue and incidental music. Mix the voice and ducked instrumental score with two short related tones at obstacle and payoff. Target -15 LUFS and -2 dBTP. Hold the CTA for 2.5 or 3.75 seconds. Encode H.264, yuv420p, AAC stereo at 48 kHz with fast start. Check decoded duration, A/V length disagreement within 100 ms and non-silent audio.

| Beat                  | 15 s vertical or wide | 30 s vertical or wide                    |
| --------------------- | --------------------- | ---------------------------------------- |
| Hook                  | 0 to 1.75 s           | 0 to 1.75 s                              |
| Obstacle and reaction | 1.75 to 4.75 s        | 1.75 to 8 s                              |
| Extra detail          | None                  | 8 to 11.5 s                              |
| Real demo and proof   | 4.75 to 9.25 s        | 11.5 to 19 s                             |
| Payoff                | 9.25 to 12.5 s        | 19 to 23.5 s, product reprise to 26.25 s |
| End card              | 12.5 to 15 s          | 26.25 to 30 s                            |

## Costs and limits

One Studio credit represents one US cent. These are estimates using the repository's [video catalog](../apps/core/src/lib/image-studio/video-catalog.ts), [voice and music prices](../packages/utils/src/talking-video-credits.ts), [image overrides](../apps/core/src/lib/image-studio/catalog-overrides.ts) and [benchmark token rates](../apps/core/src/services/evals/ownerbench/token-prices.ts). They exclude tax, compute, storage, distribution, unrelated agent turns and ad placement. Refresh the verified rate tables when contracts change.

| Draft                                  | Estimated media, USD | Estimated model tokens, USD | Typical total, USD |
| -------------------------------------- | -------------------: | --------------------------: | -----------------: |
| Text slideshow with existing photos    |               0.1000 |        0 for supplied lines |             0.1000 |
| 20 s site tour, 260 characters         |               0.1235 |                      0.0021 |             0.1256 |
| Same spoken short with a Muse opener   |               0.1335 |                      0.0021 |             0.1356 |
| 20 s presenter, site, music and B-roll |               1.8269 |                      0.0021 |             1.8290 |
| 15 s commercial, 100 characters        |               1.1100 |                      0.0117 |             1.1217 |
| 30 s commercial, 200 characters        |               1.3200 |                      0.0144 |             1.3344 |

- Speech costs $0.08 per thousand characters. Alignment is $0.008 per minute, the bed $0.10, a Muse opener $0.01. A presenter adds $0.05 per started second, site cutout about $0.01017 per second and optional B-roll $0.50.
- Each five-second 768P hero or payoff costs $0.40 at $0.08/s. One or two five-second Turbo inserts cost $0.20 each at $0.04/s. Thus 15 or 20 generated seconds cost $1.00 or $1.20 before audio. One retake adds $0.20 or $0.40 plus review. The up-front caps are **152 and 174 credits** including conservative speech headroom and the most expensive retake. Delivery uses actual take count, narration length and the edit duration for alignment, rounded up to whole credits. Unused retry allowance is never debited.
- Writing assumes DeepSeek Flash at $0.30/M input and $1.20/M output, with 3,000 in and 1,000 out for short scripts or 6,000 in and 1,500 out for direction. Supplied scripts need no writer. For visual review budget an illustrative $1/M input and $4/M output, 1,900 input tokens including frames and 200 output per take. That is $0.0027 per review. This is a planning assumption. Check actual Gateway usage before rollout. Core limits context, output tokens, model retries and shot count. The media cap covers the Studio debit. Direction and judging run on the service's Gateway budget.

## Ownership, scheduling and recovery

The job stays a Studio `TALKING_VIDEO` with a commercial brief in settings. Scope projects, images and billing to the existing actor. The unique project and idempotency key, serializable quote check and submission claim run before model work. Evaluation workspaces refuse the purchase. Each callback or poll claims the current provider request, checks access and records the attempt before paid review or resubmission. The next model and request ID replace the active pair on the same row. A late callback cannot buy another take. The music callback triggers the final composite. Only asset insertion debits the job. If submission is ambiguous, reconcile by request ID where available. Without an ID, the row stays uncertain and requires a provider history check before a fresh key is safe. Never replay an interrupted purchase blindly.

The CMO production sync considers an approved strategy, website, active Cuso with the new capability, an active or trialing paid subscription and adequate credit. Test copies, evals and Tester-only projects are excluded. A week starts Monday UTC. Starter gets Monday, Growth adds Wednesday, Scale adds Friday. The UTC windows are Monday through Tuesday, Wednesday through Thursday and Friday through Sunday. Each sync considers only the current window. Activation, upgrades and delayed syncs never trigger purchases for closed windows. The key `cmo-commercial:<monday>:<slot>` survives plan changes. The reservation transaction rechecks eligibility and the current slot. Failed or canceled jobs consume the slot to prevent a runaway purchase loop. At 174 credits each the maximum weekly quotes are 174, 348 and 522 credits. Extra requests have separate keys and never change the weekly count. Chat lists the drafts. TikTok still requires personal confirmation.

## Request a draft

Use an ordinary writable Project for the project API, CLI or MCP. Managed CMO Projects keep their write lock. Ask Cuso directly in Chat for those. `cmo-v37` is the live CMO hire default, inheriting `generate_edited_video` from `cmo-v35` (`v45` stays opt-in for personal Soko Bots, subject to the repository's eval release gate). A direct owner chat request can use `generate_edited_video` with `projectId`, `maxCredits` and `edit`. Set `edit.kind` to `commercial` with the brief below, omitting the HTTP key and cap, or `short` with `format`, `script`, optional `hookLine`, `voice`, `languageCode`, `assetIds` and a real `launchDate` for a launch. Automated turns cannot invoke the extra purchase tool.

| Core operation under `/v1/projects/{id}/image-studio` | CLI after `sokosumi projects`              | MCP in `image-studio`                    |
| ----------------------------------------------------- | ------------------------------------------ | ---------------------------------------- |
| POST `/commercial-video-jobs`                         | `image-studio-commercial-video PROJECT_ID` | `projects_image_studio_commercial_video` |
| POST `/short-video-jobs`                              | `image-studio-short-video PROJECT_ID`      | `projects_image_studio_short_video`      |
| GET the Studio                                        | `image-studio PROJECT_ID`                  | `projects_image_studio`                  |

Pass the JSON via CLI `--input-json` or `--input-file`. MCP takes `id`, `body` and optional `workspace`. Commercial defaults are 15 seconds and 9:16. Optional `assetIds` accepts up to four distinct Studio image IDs from this project. A short uses `pictureAssetIds` or `pictureFileIds`. Reuse the key on transport retries. A 201 means the job was created or replayed. Check its status and asset in Studio, or use `wait_for` and `get_video` in chat.

```json
{
  "prompt": "A parent finds an old tape. Show how the filter removes hiss so the family can hear a child's laugh.",
  "product": "Tape restoration",
  "angle": "Recognizing a familiar sound",
  "cta": "Restore a recording",
  "durationSeconds": 30,
  "aspectRatio": "16:9",
  "maxCredits": 174,
  "idempotencyKey": "family-tape-wide-01"
}
```

## Offline rehearsal

Use Node 26 and a local FFmpeg build with libass, libx264 and AAC. Set `FFMPEG_PATH` to that binary. Set `VIDEO_REVIEW_DIR` to an existing empty directory to keep the short, timing cuts and commercial masters. Point `VIDEO_REVIEW_FONTS` to a local directory containing Montserrat Black to check the production typeface.

```sh
pnpm --filter @sokosumi/core test src/lib/image-studio/commercial- src/lib/image-studio/talking-video-edit.integration.test.ts src/services/image-studio-talking-video-jobs.test.ts
```

The integration fixtures use test patterns, synthetic product screens, tones and a fallback font when no font directory is supplied. For a real delivery, inspect the muted opening and all frame sheets, scrub boundaries, check the read against the product name, listen on small speakers, and verify the logo, proof, safe areas and CTA at phone size. A frame count cannot certify acting, pronunciation, motion continuity or commercial effectiveness.
