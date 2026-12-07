# CMO user flows

What an owner typically does with Cuso, from hiring on, and what they expect. Rough steps, not a script. Use them to test CMO end to end and to judge whether a change helps.

## Setup

| Flow                                                   | State (2026-12-01)                                                                                                                                   |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Hire and research](setup-hire-and-research.md)        | Invite-only (`CMO_HIRE_ALLOWLIST`). Progress fixed; "What I found so far" removed; "See your brand" unlocks once the reveal lands.                   |
| [Brand](setup-brand.md)                                | Works; light page-matched bottom action bar                                                                                                          |
| [Strategy](setup-strategy.md)                          | Works; 3-step loading checklist (no Live box); one-at-a-time question card; light action bar; `cmo-v30` buyer-aware channel weighting                |
| [Subscribe](setup-subscribe.md)                        | Works; opens on Monthly + Growth (saving on the Yearly switch), posts a month per plan, one legal line                                               |
| [Launch](setup-launch.md)                              | Works; connect a network to launch, or skip for now; month progress on Today and a strip on every other page, paused included                        |
| [Later changes](setup-later-changes.md)                | Works (`cmo-v30` live default); inline social disconnect confirmation; Marketing Council debate & Results prompt CTAs; Connect MCP agent in Settings |
| [MCP zero-website onboarding](mcp-agent-onboarding.md) | Phase 1: Polar-first `cuso_register`, SEP-2640 skills, direct OAuth callbacks (`mcp.cmo.xyz`)                                                        |
| [Daily test copy](test-copy.md)                        | Works; for testers only                                                                                                                              |

## After setup

| Flow                                                      | Channel                                           | State (2026-12-05)                                                                                                                                           |
| --------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [LinkedIn posts](linkedin-founder-posts.md)               | LinkedIn                                          | Works; posts as a company Page or the profile                                                                                                                |
| [X every day](x-daily-posts.md)                           | X                                                 | Works                                                                                                                                                        |
| [Instagram posts and Reels](instagram-posts-and-reels.md) | Instagram, Facebook, YouTube Shorts               | Works; a login with several Facebook Pages picks                                                                                                             |
| [TikTok videos](tiktok-videos.md)                         | TikTok                                            | Works (`cmo-v30` `launchVideoStorytelling`); the owner confirms each video                                                                                   |
| [Comment replies](comment-replies.md)                     | Instagram, Facebook, YouTube, X, LinkedIn, TikTok | Works (LinkedIn and TikTok via Zernio)                                                                                                                       |
| [Reacting to news](news-reactions.md)                     | Any connected network                             | Works                                                                                                                                                        |
| [What's working (Trends)](trends.md)                      | All social networks and Meta Ads                  | Works end to end (`cmo-v31` live default enables Trend Radar, `/trends`, and chat watchlist management)                                                      |
| [Search ads](search-ads.md)                               | Google Ads and Meta Ads                           | Works up to Launch for Google Ads; `cmo-v31` live default plans Meta Ads drafts for paused campaign creation (#9136)                                         |
| [SEO pages](seo-pages.md)                                 | The owner's website                               | Weekly report, before and after, articles on ask                                                                                                             |
| [Newsletter](newsletter.md)                               | Email                                             | Works in `/newsletter`: custom verified sending domain, CSV subscriber import with consent, issue editing, 1-click approve & send/schedule, and 30-day stats |
| [Month review](month-review.md)                           | All                                               | Works; weekly metrics adaptation + optional 3-lens Marketing Council stress-test                                                                             |
| [Asking Cuso in chat](chat-a-message.md)                  | Chat                                              | Works; the message shows at once with "Sending…", then Cuso's working row; links inside bold and lists render                                                |
| [Chat failures](chat-usage-limit.md)                      | Chat                                              | Shows a usage-limit notice or a safe fallback                                                                                                                |
| [Cuso got better](cuso-upgrade.md)                        | Any                                               | Works; one dialog per member per version move (`cmo-v30` adds 3 `whatsNew` lines)                                                                            |
