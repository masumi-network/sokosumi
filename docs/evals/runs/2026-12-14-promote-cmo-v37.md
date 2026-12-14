# Eval record: promote-cmo-v37

- Date: 2026-12-14
- Base commit: `580cf19410` (after PRs #9537, #9538, #9539, #9540, #9541, and #9542 merged to `main`)
- Default change: `CMO_SOKO_BOT_VERSION_ID` promoted from `"cmo-v35"` to `"cmo-v37"`
- Capabilities inherited on `cmo-v37`: `cmo-v35` weekly commercial drafts and `generate_edited_video`, `cmo-v36` `outcomeMeasurement`, and `cmo-v37` `singlePassSocialPosts: true` on `strongModel: "openai/gpt-6.2-sol"`

## Verified evidence across PRs #9537 to #9542

| PR    | Area                              | Key measured result                                                                                                                                                     | Measured spend / delta                                                                   | Report                                                                           |
| ----- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| #9537 | Editorial planning pipeline       | 2/2 CMO plan cases passed; 4 distinct buyer-decision headlines, 268 planned posts vs 264 floor, 0 repeats across 152 entries, all 4 funnel steps covered                | $0.08 local plan run (`01a270fb-a24a-73ee-b285-73e8d61b0105`)                            | [2026-12-13-cmo-editorial-pipeline.md](2026-12-13-cmo-editorial-pipeline.md)     |
| #9538 | Short video frame QA and repair   | Automated rendered-frame blank/stall scan + vision review + one-pass repair before delivery; local ffmpeg integration tests pass; 18/18 deterministic checks pass       | $0.00 local plan runs (`01a27106`, `01a27111`)                                           | [2026-12-13-cmo-reels-frame-qa-retry.md](2026-12-13-cmo-reels-frame-qa-retry.md) |
| #9539 | X and LinkedIn single-pass writer | Blind holdout won 12/12 pairs vs `cmo-v36`; mean score rose from 2.771 to 3.854 / 5 (`cmo.xyz` 2.750 to 3.938, `nmkr.io` 2.688 to 3.625, `entry.fyi` 2.875 to 4.000)    | $0.00997/post uncached ($0.00535 cached) vs $0.00680 on v36; $1.512 total lab spend      | [2026-12-12-post-quality-lab.md](2026-12-12-post-quality-lab.md)                 |
| #9540 | Feed image grounding and photo QA | 61 lab PNGs inspected across 9 contact sheets; Taste 4 to 8, Post punch 4 to 8, Phone contrast and type 6 to 9; negative control caught 3/3 low-contrast frames         | $0.1585 total lab spend; $0.0380 selected 9-slot replay ($0.0042/slot), $0 for cards     | [2026-12-13-cmo-image-quality-lab.md](2026-12-13-cmo-image-quality-lab.md)       |
| #9541 | Instagram carousel single-pass    | Across two fresh holdout sets, carousels won 5 pairs, lost 0, split 1; first set 3.04 to 4.21, final shorter prompt 3.46 to 4.00; 0 formatting flags on final carousels | $2.0399 total lab spend; +$0.0557/month for 5 carousel pairs (+$0.00159/task across mix) | [2026-12-13-cmo-posts-wave2-lab.md](2026-12-13-cmo-posts-wave2-lab.md)           |
| #9542 | Original vertical short videos    | Final cuts won 6/6 blind comparisons (2.46 to 3.25 / 5); voice-to-picture fit rose 2.00 to 3.67; isolated edit won 6/6 with homepage inserts falling from 9 to 0        | $1.7506 total lab spend; $0.0671 vs $0.0320 for 3-brief script batch (now at low effort) | [2026-12-13-cmo-reels-wave2-lab.md](2026-12-13-cmo-reels-wave2-lab.md)           |

## Scope and boundaries

- `cmo-v37` routes only eligible original educational and product pieces on X, LinkedIn, Instagram carousels, and original vertical shorts (TikTok, Instagram Reels, YouTube Shorts) through single-pass `strongModel` writing.
- Offers, news reactions, humor/memes, presenter videos, cross-posted copies, and repair routes keep their existing behavior.
- Existing customers stay on their hired version until upgraded; promoting `CMO_SOKO_BOT_VERSION_ID` moves new hires onto `cmo-v37` and freezes `cmo-v35` and `cmo-v36`.
- Lab scores measure editorial and visual quality on representative English fixtures rather than live audience engagement or conversion; open targets (such as reaching 4.3/5 on carousels and multi-state product payoffs in short videos) remain tracked for future waves.

## Verdict

Promote `CMO_SOKO_BOT_VERSION_ID` from `cmo-v35` to `cmo-v37`. Every piece of the buyer-decision writing and visual verification stack across PRs #9537 through #9542 is merged on `main`, verified by blind paired comparisons and rendered-media checks, and bounded in incremental model cost.
