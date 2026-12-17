# CMO.xyz for Claude

Cuso is an AI CMO from CMO.xyz, by Sumico, Inc. He researches your business, writes a monthly strategy for you to approve, then makes and schedules your posts. This plugin connects Claude to Cuso, so you can hire him and check on his work without leaving the chat.

## What it adds

- **The CMO.xyz connector** at `https://mcp.cmo.xyz`. Claude can read Cuso's work, message him, and get approval links for you.
- **`/cmo:briefing`**: today's brief. Where Cuso stands, what needs you, and the next posts. Where Claude shows apps, it opens Cuso's Today.
- **`/cmo:hire`**: hire Cuso for your website. Pick a plan, let him research your business, then approve his strategy.

Cuso's own guides (onboarding, strategy, channels and more) come from the connector, so they stay current without updating the plugin.

## How to use it

1. Install the plugin and click **Connect** on CMO.xyz.
2. Sign in to CMO.xyz, or create an account, and allow Claude access.
3. Run `/cmo:hire` with your website, or `/cmo:briefing` if Cuso already works for you. You can also ask in your own words, for example "what does Cuso need from me today?"

Nothing goes live because Claude said so. You approve the strategy and each post yourself, through a link that opens on CMO.xyz.

## What data it sends

The plugin itself sends nothing. When you use it, Claude sends your requests to CMO.xyz over the connector: your website address, your email if you sign up through Claude, what you ask Cuso, and the changes you ask for. CMO.xyz sends back your business's Cuso data, such as the Brand Brain (what Cuso knows about your business), the strategy, posts and channels. Signing in happens on CMO.xyz; Claude never sees your password. To stop, disconnect CMO.xyz in Claude's connector settings.

- Privacy policy: https://www.cmo.xyz/privacy
- Terms: https://www.cmo.xyz/terms
- Support: https://www.cmo.xyz
