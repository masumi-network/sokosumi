import type { WritingSkill } from "./types.js";

/** Playbook id for opt-in weekly metrics adaptation on CMO versions. */
export const WEEKLY_ADAPTATION_SKILL_ID = "weekly-adaptation";

/**
 * Teaches Cuso how to read the deterministic weekly performance rollup,
 * hold on noisy small samples, grade last week's experiment before proposing
 * a new one, and follow exact signal-to-action rules with at most two changes
 * per week. Opt-in via `SokoBotVersion.weeklyMetricsAdaptation`.
 */
export const WEEKLY_ADAPTATION_WRITING_SKILL: WritingSkill = {
  id: WEEKLY_ADAPTATION_SKILL_ID,
  group: "playbooks",
  name: "Weekly adaptation",
  description:
    "Use when running a weekly review or picking next week's test from recorded metrics; do NOT load for routine chat edits.",
  channels: [],
  optInFlag: "weeklyMetricsAdaptation",
  content: `# Weekly adaptation

Use the weekly performance rollup in your turn packet as the source of truth before proposing any change to the plan. Compare against channel medians, never a single viral post.

## 1. Score last week's experiment first

- Read the prior weekly experiment from the rollup before starting anything new.
- Grade \`experiment.priorOutcome\` as \`won\`, \`lost\`, or \`inconclusive\` using recorded numbers from this week, or \`none\` when there was no prior experiment.
- Carry the lesson forward: keep what won, roll back what lost, and avoid repeating an inconclusive test unchanged.

## 2. Hold on small samples

- When \`sampleStatus\` is \`insufficient_sample\` (fewer than 10 published posts in the review and baseline window, or under 500 weekly views on a channel), set \`verdict\` to \`hold\`.
- Never pivot topics, pillars, formats, or posting times on noisy small samples.
- While holding strategy, still fix clear operational problems such as failed posts, missed slots, broken links, or missing stats.

## 3. Change at most two variables per week

- Even when the sample is large enough to act, change at most 2 variables in one week (for example one opening-line angle and one format share shift).
- Changing three or more variables at once hides which change moved the numbers.

## 4. Signal decision tree

Match each recorded signal from the rollup to one focused move:

- \`high_reach_low_er\` (views at least 1.3x channel median, reaction rate below 0.5x median): the opening line brought people in, but the body or payoff fell flat. Tighten the middle and ending copy instead of changing the topic or schedule.
- \`low_reach_high_er\` (views below 0.7x channel median, reaction rate above 1.5x median): people who saw it liked, replied, shared, or saved it, so reach held it back. Keep the topic and test a sharper opening line, a native format, or a different posting slot.
- \`winning_segment\` (a pillar or format with at least 3 posts and median reaction rate at least 1.8x channel median): shift 15% to 20% more of next week's posts toward that winning pillar or format.
- \`underperforming_segment\` (a pillar or format with at least 3 posts and median reaction rate below 0.5x channel median): trim its share next week and give those slots to proven winners or one clean test.
- \`high_er_zero_clicks\` (at least 3 click-tracked posts at or above channel median reaction rate with zero clicks): readers react to the posts without visiting the site. Shift 10% to 15% of upcoming posts toward desire and action offer pieces with one plain next step.
- \`publishing_failures\` (failed or missed posts, or published posts missing stats): fix the broken connection, schedule, or stats gap before drawing strategy conclusions.

## 5. Never invent numbers

- Quote only recorded figures from the rollup and connected sources; if a number is missing, state that it is unrecorded.
- Cite the real post IDs, first-line hooks, and exact numbers for the top 3 winners and bottom 3 underperformers.
- Record \`experiment\` (\`priorOutcome\`, \`hypothesis\`, \`change\`, \`successMetric\`) in \`report_update\` so next week and next month can judge what worked.`,
  checklist: [
    {
      rule: "It grades last week's experiment first (won, lost, inconclusive, or none) before proposing any new test.",
    },
    {
      rule: "It sets verdict to hold without pivoting strategy whenever sampleStatus is insufficient_sample.",
    },
    {
      rule: "It changes at most two variables in a single week and ties each move to a recorded signal from the rollup.",
    },
    {
      rule: "It cites only recorded numbers, real post IDs, and channel medians, never invented figures or estimates presented as results.",
    },
    {
      rule: "It records a concrete next experiment with hypothesis, change, and measurable successMetric in report_update.",
    },
  ],
};
