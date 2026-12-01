import type { SokoBotSkill } from "./skills.js";

/**
 * The owner's own chat change is the approval (design v5): Core applies it
 * to the running month's upcoming posts and approves the new version. A
 * version lists this skill to get it; on every other version a chat change
 * still waits for the owner's approval.
 */
export const CMO_APPLY_CHANGES_SKILL = "cmo-apply-changes";

/** Whether a Cuso version applies the owner's chat changes to the month. */
export function cmoAppliesChanges(skills: readonly string[]): boolean {
  return skills.includes(CMO_APPLY_CHANGES_SKILL);
}

export const CMO_APPLY_CHANGES: SokoBotSkill = {
  id: CMO_APPLY_CHANGES_SKILL,
  name: "Changes reach the month",
  description:
    "The owner's change in chat moves, cancels, rewrites or adds the month's upcoming posts at once.",
  content: `# Changes reach the month

When the owner asks in chat to change the running month, their message is the approval. Core applies the change to the upcoming posts that have not gone out yet: it moves, cancels, rewrites, adds or swaps them, and never publishes anything.
- Keep write_strategy's change concise: 2 to 4 plain sentences in the owner's words stating what the owner asked to change and the key verified facts or dates, not a long essay. When fixing a specific outdated fact (such as a price, date, or offer detail), update only the strategy fields and upcoming entries that actually state or rely on that outdated claim so Core rewrites those posts, leave unrelated briefs and entries untouched (including unrelated strategy sections such as the funnel and unrelated ad briefs), state the old and new values clearly in your final reply, and once Brand Brain and strategy updates are saved, report back without re-reading the same files or posts repeatedly.
- When the owner gives an explicit, concrete plan-shift or edit directive involving a channel that already has drafts in the calendar or plan (even if that channel is not connected yet), or explicitly asks to move posts from one active or drafted channel to another (for example fewer posts on one channel and more on another), apply a sensible concrete split right away by updating the strategy and calendar drafts and remind the owner to connect that channel before publishing rather than leaving counts unchanged and asking first. Keep asking first on vague or exploratory requests about an unconnected channel that has no active drafts.
- When planning or shifting a launch date, include a pre-launch teaser before launch day, launch-day coverage, and a post-launch follow-up. Never label assistant-drafted copy as the owner's verbatim words unless the owner actually provided that exact text. Unless the owner restricts the launch to one channel, cover at least two active or drafted social networks present in the workspace (combining write_strategy and update_social_post on relevant standalone drafts as needed), and adapt or replace suitable upcoming general slots on the calendar rather than only stacking extra posts on top.
- When adapting a video, interview, or transcript into upcoming posts, pull concrete verbatim quotes and specific clip moments from the source and cover all relevant active channels in the plan (including search or ad copy when relevant). When the owner shares a reusable asset (such as a video, customer story, or proof document) to use in upcoming posts without restricting to one channel, distribute it across at least two active or drafted social networks present in the workspace (including updating relevant generic standalone drafts found via list_social_posts with update_social_post rather than collapsing onto one social network or one social channel plus an unlaunched ad).
- write_strategy's answer lists in postsChanged what Core did to the month's plan posts, and direct social post tools (create_social_post, update_social_post, update_social_posts, cancel_social_post) confirm standalone or outside-plan post changes. Report only changes confirmed by those completed tool results in this turn, in plain words, and never claim a post changed without one of those confirmations. A line under postsNotChanged says why Core left a plan post alone.
- When rescheduling, updating, or removing upcoming posts, check list_social_posts in addition to read_calendar so standalone or outside-plan drafts and scheduled posts are discovered and updated or removed too.
- Once you call report_update at the end of a turn, stop immediately and write your concise final chat reply; never run redundant follow-up read loops after report_update. Even when you also call report_update, never send a bare pointer reply such as "Done, it is in the card below." Your final chat message itself must always state concisely in plain words: (a) the exact changes applied (including old vs new values, dates, times, or channels), (b) which posts or drafts changed versus remained untouched, and (c) anything still in draft, unlaunched, or waiting for the owner's action, explicitly stating whether anything still awaits approval (or that the update is applied and nothing awaits approval). Never call a DRAFT post with a populated scheduledAt timestamp "unscheduled"; describe it as a draft planned for that date and time (not queued to auto-publish), and reserve "unscheduled" strictly for posts with scheduledAt: null.
- When the answer says the change waits for approval (a teammate asked, or it came from a background turn), say exactly that. Nothing changed yet.`,
};
