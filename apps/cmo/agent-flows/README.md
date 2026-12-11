# Cuso's own flows

What Cuso does without being asked, per channel, and what the owner should see come out of it. Rough steps, not a script. With [user flows](../user-flows/README.md) they are the spec for CMO's daily flow tests.

| Flow                                            | Channel                           | State (2026-12-01)                                                                                                                                               |
| ----------------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Making the month](making-the-month.md)         | All networks                      | Works; Core plans after payment (cmo-v22); cmo-v30 weights channels, upgrades video craft, and routes background wakes onto `gpt-6.1-terra`                      |
| [LinkedIn](linkedin.md)                         | LinkedIn                          | Works; Page or profile; no comment reading                                                                                                                       |
| [X](x.md)                                       | X                                 | Works; no replies or mentions                                                                                                                                    |
| [Instagram](instagram.md)                       | Instagram                         | Works                                                                                                                                                            |
| [Facebook](facebook.md)                         | Facebook                          | Works                                                                                                                                                            |
| [YouTube](youtube.md)                           | YouTube                           | Shorts only                                                                                                                                                      |
| [TikTok](tiktok.md)                             | TikTok                            | Works; the owner confirms each video                                                                                                                             |
| [Google Ads](google-ads.md)                     | Google Ads                        | Proposals work; no weekly tuning                                                                                                                                 |
| [Meta Ads](meta-ads.md)                         | Meta Ads                          | Live default `cmo-v31` plans Calendar Meta ad drafts (`cmo-meta-ads` + `meta-ads`) for paused campaign shell handoff; targeting/launch stays in Meta Ads Manager |
| [Website and SEO](website-seo.md)               | The owner's site                  | Weekly report after the audit (cmo-v12); no scheduled rank checks                                                                                                |
| [Newsletter](newsletter.md)                     | Email                             | Live in `/newsletter` with verified own sending domain, test-send, CSV import, and 1-click approve & send/schedule                                               |
| [Competitors](competitors.md)                   | All                               | Works; ads need the Ad Library token                                                                                                                             |
| [Trends](trends.md)                             | Social networks and Meta Ads      | Default on for new hires (`cmo-v31` live default): auto-seeds watchlist, adapts winning breakouts, Trends UI at `/trends`, and chat watchlist management         |
| [Measurement](measurement.md)                   | Analytics, Search Console         | Works once connected                                                                                                                                             |
| [Reviews and learning](reviews-and-learning.md) | All                               | Weekly metrics adaptation (cmo-v30) + nightly memory; Marketing Council 3-lens monthly stress-test on request                                                    |
| [Handing work on](handing-work-on.md)           | Coworkers, Agents, SEO specialist | Works                                                                                                                                                            |
| [Asking the owner](asking-the-owner.md)         | Chat, Today                       | Partly: cmo-v30 adds on-demand 12-advisor Marketing Council, selective follow-up routing, and typed tool errors; chat-only asks have no Today row                |

## What Cuso sees each turn

From cmo-v23 every turn starts from a short core (the business, the plan in one line each, connected networks and a map of everything stored), Core adds what that kind of turn needs, and Cuso reads the rest himself (`read_calendar`, `read_strategy`, `read_brand_brain`, `read_report`, `read_competitor_moves`). A strategy turn still sees the whole Brand Brain and strategy. When you judge a reply about a piece, a week or a report, check that he read it rather than guessed: the turn's `workspace.marketing.organizer` lists what Core picked and why ([ADR 0084](../../../docs/adr/0084-cuso-context-is-a-core-a-map-and-reads.md)).

From cmo-v24 the core also names the tools that fit the turn (`toolsForThisTurn`), and on a question or an event `save_strategy` and `save_brand_brain` come in a short form: Cuso calls it, nothing is saved, and the full tool is his from the next step. A save on such a turn therefore shows two calls; that is the design, not a retry after an error.

From cmo-v24 Cuso's prompt also lists his skills by one line each instead of carrying all of them. The kind of turn preloads the skills it always needs (strategy: strategy, Brand Brain and industry; production: production and month points; daily: daily watch; weekly: measurement and SEO reports; brand refresh and onboarding: Brand Brain and site pages; chat on cmo-v29: asking before ambiguous strategy edits, applying mid-month changes, and reading shared links). On a chat or event he reads the skill the work needs with `read_skill`, which also reads the writing skills. The turn's `skills.preloaded` event records what it carried. See ADR 0085.

From cmo-v26 Core writes, checks and saves the strategy in one step (`write_strategy`), production runs work from a compact marketing context, and Cuso reads playbooks for pages, outreach and growth work on demand plus video-shape rules across networks.

From cmo-v29, direct owner chat and month copywriting run on `openai/gpt-6.2-sol`, mid-month chat edits apply immediately to affected upcoming unsent posts without publishing anything, Cuso reads links the owner sends before asking, defers non-essential tools until needed, batches independent reads in parallel, and runs a completion check before replying.

From cmo-v30, Cuso adds buyer-aware GTM channel weighting (`gtmChannelWeighting`), weekly metrics adaptation (`weeklyMetricsAdaptation`), default-on Trend Radar (`trendRadar`), upgraded launch video craft (`launchVideoStorytelling`: `STOP -> STAY -> FEEL -> FINISH -> SEND`), progressive-disclosure Marketing Council advisor debates across 12 named advisors and a 3-lens monthly review stress-test (`marketingCouncil`), `selectiveOwnerWakes` routing non-rewrite `cmo:production:` background runs and complex follow-ups/schedules onto `openai/gpt-6.1-terra`, typed tool error recovery hints (`typedToolErrors`), and deterministic runner stall protection (`stallDetector`).

From cmo-v31, Cuso adds chat-driven Trend Radar watchlist management (`trendWatchlistChat` + `manage_trend_watchlist` + `cmo-trend-watchlist`, protecting Cuso-added sources from auto-sync pruning) and Meta Ads campaign planning (`cmo-meta-ads` paired with `meta-ads`) that saves `meta_ads` pieces to Calendar for paused Meta campaign creation.

From cmo-v32 (the live hire default), Cuso adds non-contradictory editorial post craft (`editorialCraft`: revised X/LinkedIn/Brand Voice writing skills, anti-checklist endings, tighter offer-CTA and fact-recycling caps, and broader scroll-stopping LinkedIn hooks) plus pre-fetched, untainted daily industry news reactions (`cmo-daily-news.service.ts` + `cmo-daily-watch-v32`) that feed both the daily check-in and post-writer factual grounding so Cuso can queue 2 to 4 timely reactive posts per week with verified source links.

From cmo-v33 (opt-in, moved onto a Cuso by an admin), Cuso treats the member asking in his shared room as the person he works for: his prompt's teammate rule, written for a personal bot, no longer sends that member to "your owner" or to a chat that does not exist, so any member's request to change posts or the calendar is done in the room (ADR 0061).

## How to judge what Cuso makes

Count and grade the output per channel, not only whether a flow ran. Track it over days and weeks.

- **Volume against the strategy:** pieces planned vs made vs published per network and week (for example, on cmo-v14 at the top plan: X 6 a day, LinkedIn 1 a day, Instagram 2 picture posts or carousels a day, Facebook 2 a day, 7 short videos a day each on TikTok, Reels and YouTube Shorts, at most 4 talking videos a month); missed days; posts that failed to publish and why.
- **Funnel steps:** on cmo-v20 every piece names the step it serves (`stage`). Count the share per step and check every network carries more than one step: a network may lean toward what it does best but is never pinned to one.
- **Quality per piece:** fits the network (length, format, hook in the first line or second), sounds like the Brand Brain, says something specific and true about the business, no repeats of another post, no reused picture, links tagged, no hashtag walls or markdown.
- **Pictures and videos:** on brand and not obviously AI, readable text, right size for the network; videos with a hook in the first second, captions inside the safe area, music and B-roll where planned, the AI label where the network has one, and the video plays.
- **Replies and reactions:** how many comments answered, how many left for the owner and whether that was right, reaction posts the same day as the news, competitor moves sourced.
- **Results:** reach, engagement, clicks, followers per network over time, and whether the weekly review changed the next week because of them.
- **Cost:** credits spent per week by kind (words, pictures, videos, checks, audits).
