# CMO.xyz for Claude

Cuso is an AI CMO from CMO.xyz, by Sumico, Inc. He researches your business, writes a monthly strategy for you to approve, then makes and schedules your posts. This plugin connects Claude to CMO.xyz so Claude can use what it knows from your code, notes, and product work to craft posts, render pictures and videos in CMO Studio, run email updates and ads, and give you one-click approval links without leaving the chat.

## What it adds

- **The CMO.xyz connector** at `https://mcp.cmo.xyz`. Claude can inspect your live post stats and audience replies (`cuso_results_read`), render images, short videos, and commercials (`cuso_media_generate`), write original posts and threads (`cuso_post_create`), manage drafts (`cuso_draft_manage`), run email updates (`cuso_newsletter_manage`), check paid ads (`cuso_ads_manage`), message Cuso, and prepare approval links for you.
- **`/cmo:briefing`**: today's brief. Where Cuso stands, what needs you, and the next posts. Where Claude shows apps, it opens Cuso's Today.
- **`/cmo:hire`**: hire Cuso for your website. Pick a plan, let him research your business, then approve his strategy.

Cuso's own guides (onboarding, strategy, channels, video, and more) come from the connector, so they stay current without updating the plugin.

## How to use it

1. Install the plugin and click **Connect** on CMO.xyz.
2. Sign in to CMO.xyz, or create an account, and allow Claude access.
3. Run `/cmo:hire` with your website, or `/cmo:briefing` if Cuso already works for you. You can also ask in your own words, for example "turn this release into a tweet thread and a 15-second launch video" or "what does Cuso need from me today?"

Nothing goes live because Claude said so. You approve the strategy, every post, every email send, and any live ad spend yourself through a single-use link on CMO.xyz.

## What data it sends

The plugin itself sends nothing. When you use it, Claude sends your requests to CMO.xyz over the connector: your website address, your email if you sign up through Claude, what you ask Cuso, and the posts, media briefs, or changes you ask for. CMO.xyz sends back your business's Cuso data, such as the Brand Brain (what Cuso knows about your business), the strategy, posts, post stats, and channels. Signing in happens on CMO.xyz; Claude never sees your password. To stop, disconnect CMO.xyz in Claude's connector settings.

- Privacy policy: https://www.cmo.xyz/privacy
- Terms: https://www.cmo.xyz/terms
- Support: https://www.cmo.xyz
