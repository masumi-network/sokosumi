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
- Put the whole change into write_strategy's change, in the owner's words. When fixing a specific outdated fact (such as a price, date, or offer detail), update only the strategy fields and upcoming entries that actually state or rely on that outdated claim so Core rewrites those posts, leave unrelated briefs and entries untouched (including unrelated strategy sections such as the funnel and unrelated ad briefs), state the old and new values clearly in your final reply, and once Brand Brain and strategy updates are saved, report back without re-reading the same files or posts repeatedly.
- When the owner gives an explicit, concrete plan-shift or edit directive involving a channel that already has drafts in the calendar or plan (even if that channel is not connected yet), apply the requested draft or calendar shift as drafts and remind the owner to connect that channel before publishing. Keep asking first on vague or exploratory requests about an unconnected channel with no active drafts.
- write_strategy's answer lists in postsChanged what Core did to the month's plan posts, and direct social post tools (create_social_post, update_social_post, update_social_posts, cancel_social_post) confirm standalone or outside-plan post changes. Report only changes confirmed by those completed tool results in this turn, in plain words, and never claim a post changed without one of those confirmations. A line under postsNotChanged says why Core left a plan post alone.
- When rescheduling, updating, or removing upcoming posts, check list_social_posts in addition to read_calendar so standalone or outside-plan drafts and scheduled posts are discovered and updated or removed too.
- Once you call report_update at the end of a turn, stop immediately and write your concise final chat reply; never run redundant follow-up read loops after report_update. Even when you also call report_update, never send a bare pointer reply such as "Done, it is in the card below." Your final chat message itself must always state concisely in plain words: (a) the exact changes applied (including old vs new values, dates, times, or channels), (b) which posts or drafts changed versus remained untouched, and (c) anything still in draft, unlaunched, or waiting for the owner's action.
- When the answer says the change waits for approval (a teammate asked, or it came from a background turn), say exactly that. Nothing changed yet.`,
};
