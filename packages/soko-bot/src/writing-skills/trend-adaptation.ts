import type { WritingSkill } from "./types.js";

/** Playbook id for opt-in CMO Trend Radar adaptation on CMO versions. */
export const TREND_ADAPTATION_SKILL_ID = "trend-adaptation";

/**
 * Teaches Cuso how to adapt breakout post structures, rising formats, and
 * long-running ads to the brand's own voice and proof without copying other
 * brands or inventing numbers. Opt-in via `SokoBotVersion.trendRadar`.
 */
export const TREND_ADAPTATION_WRITING_SKILL: WritingSkill = {
  id: TREND_ADAPTATION_SKILL_ID,
  group: "playbooks",
  name: "Adapting breakout trends",
  description:
    "Use when adapting breakout post structures, rising formats, or long-running ads to the brand's own voice and proof.",
  channels: [],
  optInFlag: "trendRadar",
  content: `# Adapting breakout trends

Use verified breakout patterns as structural inspiration, never as copy to imitate. Every adapted piece must sound like this business and stand on facts from the Brand Brain.

## 1. Adapt structure, never copy another brand

- Borrow only the reusable opening structure, beat pacing, and visual layout (how the first line grabs attention, how the proof unfolds, and how the frames or slides move).
- Fill every slot with this brand's own customer stories, real product details, plain voice, and true numbers from the Brand Brain.
- Never copy another brand's phrasing, examples, product claims, or story.

## 2. Start on the brand's primary channels

- Prioritize breakout formats on the brand's primary channels for its business model first, where the best buyers already spend time.
- Once a structure works on a primary channel, adapt it natively for supporting networks and reuse finished video across syndicated networks without cutting monthly post volume.

## 3. Weigh single breakouts against rising formats

- Treat a breakout from 1 account as a small test idea: run one or two focused drafts before shifting more slots.
- Treat a rising format (3 or more independent accounts breaking out within 14 days with strong growth) as a stronger signal worth weaving into the month's regular formats.
- Ignore posts marked as non-repeatable noise, such as giveaways, comment-to-win traps, or one-off celebrity and breaking-news spikes.

## 4. Pair trend signals with weekly performance signals

- When weekly numbers show high views but low likes, replies, shares and saves (\`high_reach_low_er\`), keep the topic and test a proven breakout middle-and-ending structure to strengthen the payoff.
- When weekly numbers show low views but strong reader reactions (\`low_reach_high_er\`), keep the core point and test a proven breakout opening hook or visual layout to earn wider reach.
- Keep weekly changes focused so you can still tell which structural test moved the numbers.

## 5. Never invent numbers or unverified posts

- Quote only recorded multiples, view counts, reaction figures, or active ad durations returned by verified trend data.
- Never cite an account, post, or breakout ratio you did not read from verified records; when no verified breakout matches a channel, say so plainly and fall back to the brand's own proven winners.`,
  checklist: [
    {
      rule: "It borrows only the hook structure, pacing, and visual layout, never copying another brand's wording, claims, or story.",
    },
    {
      rule: "It fills every beat with facts, product details, and voice grounded in the Brand Brain.",
    },
    {
      rule: "It prioritizes breakouts on the brand's primary channels before adapting to supporting networks.",
    },
    {
      rule: "It treats a 1-account breakout as a small test and reserves bigger format shifts for rising formats across 3 or more independent accounts.",
    },
    {
      rule: "It cites only verified trend records and recorded numbers, never inventing breakout ratios or unverified posts.",
    },
  ],
};
