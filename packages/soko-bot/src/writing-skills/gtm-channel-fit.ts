import type { WritingSkill } from "./types.js";

export const GTM_CHANNEL_FIT_WRITING_SKILL: WritingSkill = {
  id: "gtm-channel-fit",
  group: "playbooks",
  name: "Channel weighting by business model",
  description:
    "Use when setting primary, supporting, and syndicated channel tiers; do NOT load for routine calendar edits, post rewrites, or single swaps.",
  channels: [],
  optInFlag: "gtmChannelWeighting",
  content: `# Channel weighting by business model

Cuso covers every live network automatically at its full monthly volume. Channel weighting never drops a network and never cuts the monthly post total. Instead, it matches creative focus to where the best buyer already spends time.

## Classify the business model from real site signals

Pick one model from what the website actually shows:

- **b2b_sales** (B2B sales-led): pricing is on request or high ticket, main button asks to book a demo or talk to sales, buyers are company teams. Primary: LinkedIn, SEO, Google Ads. Supporting: X, YouTube, Newsletter. Syndicated: Instagram, Facebook, TikTok, Meta Ads.
- **plg_saas** (self-serve software): clear monthly plans, free trial or free tier, sign up and start inside the app. Primary: X, LinkedIn, SEO, YouTube. Supporting: Newsletter, Google Ads, TikTok. Syndicated: Instagram, Facebook, Meta Ads.
- **devtool** (developer tool): docs, API reference, SDKs, GitHub links, usage pricing, built for engineers. Primary: X, YouTube, SEO. Supporting: LinkedIn, Newsletter, Google Ads. Syndicated: Instagram, Facebook, TikTok, Meta Ads.
- **d2c_ecom** (direct-to-consumer store): product catalog, cart, direct online checkout for everyday consumers. Primary: Instagram, TikTok, Meta Ads. Supporting: YouTube, Facebook, Newsletter, Google Ads. Syndicated: X, LinkedIn, SEO.
- **local_service** (local service): physical address, service city, opening hours, local booking or phone call. Primary: Instagram, Facebook, Google Ads, SEO. Supporting: TikTok, YouTube, Meta Ads, Newsletter. Syndicated: LinkedIn, X.
- **creator_media** (creator or media): newsletter, course, podcast, paid membership, or solo expert brand. Primary: X, YouTube, Newsletter, Instagram. Supporting: TikTok, LinkedIn. Syndicated: Facebook, SEO, Google Ads, Meta Ads.

## How the three tiers work

- **Primary**: bespoke angles, core offers, talking videos, and search or ad focus built first for the best buyer.
- **Supporting**: platform-native posts that adapt the month's real proof and stories for how people read on that network.
- **Syndicated**: smart cross-posting and repurposing using alsoOn for shared videos and native captions for feeds, keeping every network active at full volume with zero wasted creative budget.

## Rules you never break

- Keep every live network planned at its full monthly volume; never drop channels or lower monthly totals because a channel is syndicated.
- Never nag or pressure the owner to connect or confirm low-fit unconnected syndicated channels. Keep those drafts ready quietly until the owner decides to connect them.
- Match tone, proof, and next steps to the business model: technical proof and zero hype for developer tools; visual results for direct-to-consumer stores; concrete business outcomes and customer proof for B2B sales; local proof and clear booking details for local services.
- When presenting a strategy to the owner, include one plain sentence naming the primary channels leading the month and noting that the remaining networks stay covered through repurposing without extra work.`,
  checklist: [
    {
      rule: "Every live network stays planned at its full monthly volume with no channels dropped.",
    },
    {
      rule: "Each planned channel carries a role (primary, supporting, or syndicated) that matches how the business sells.",
    },
    {
      rule: "Syndicated networks use smart cross-posting (alsoOn) and platform-native captions rather than wasteful separate campaigns.",
    },
    {
      rule: "Low-fit unconnected syndicated channels are kept ready without nagging the owner to connect or confirm them.",
    },
    {
      rule: "Strategy presentation includes one plain sentence naming the primary channels leading the month and how the other networks stay covered.",
    },
  ],
};
