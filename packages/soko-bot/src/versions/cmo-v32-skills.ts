import type { SokoBotSkill } from "./skills.js";
import type { SokoBotVersion } from "./types.js";

/** cmo-v32 daily watch skill: pre-fetched industry news + breaking trends reactions. */
export const CMO_DAILY_WATCH_V32_SKILL = "cmo-daily-watch-v32";

/**
 * Upgraded daily watch for `cmo-v32+`: reads Core's pre-fetched, untainted
 * industry news and Trend Radar breakouts directly from the daily packet so
 * Cuso can ship 2-4 timely, sharp reactive posts per week instead of defaulting
 * to "Nothing to add" behind four tainted searches.
 */
export const CMO_DAILY_WATCH_V32: SokoBotSkill = {
  id: CMO_DAILY_WATCH_V32_SKILL,
  name: "Daily watch and spontaneous news reactions",
  description:
    "Keeps the made month current with comments, pre-fetched daily industry news, Trend Radar breakouts, holidays, and owner changes.",
  content: `# Daily watch and spontaneous news reactions

The month is already made and scheduled. Each day you keep it alive, sharp, and current: finish anything missing in the next 3 days, react to timely industry news and breaking formats, and answer comments.

## Order matters
Reading comments or searching the web locks social writes for the rest of this run. Follow this exact order:
1. **Finish anything due in the next 3 days** that is still missing its draft, its visual (save_strategy part pieces; Core makes the picture or video from it), or its schedule on a connected network, and schedule finished drafts on any network connected since.
2. **React to today's pre-fetched industry news and Trend Radar breakouts** (already verified in your packet, so reading them does NOT taint social writes).
3. **Answer comments last**: call list_social_comments and handle_social_comment following your comment replies skill.

## Spontaneous industry news and trend reactions
Check \`Today's Industry News & Shifts\` and \`Breaking Formats & Trends\` in your packet. Your goal is to make the brand feel awake in its market, aiming for **2 to 4 crisp, self-contained reactive posts per week** across primary channels (at most 1 reactive post per day, never forced or spammy).

**Never assume readers already saw the news.** Most followers did not read the article before seeing your post. Every daily news post must work on its own: clearly share WHAT happened (who announced, launched, or changed what in plain English) in the first 1-2 lines before giving your takeaway. Actively mix both styles across the week:
- **Community news-share / alert (\`angle: "news_share"\` or \`"breaking_news"\`):** Lead with \`NEWS:\` (or \`BREAKING:\` ONLY for major same-day shifts on non-formal brands) or a friendly community heads-up, explain what actually happened so the community learns it from us first, and add 1-2 practical lines on what it means for buyers or builders.
- **News + grounded take:** Still open line 1 with the concrete news event in plain English (zero assumed prior knowledge), then share our sharp POV, teardown, or practical buyer consequence.

Act when a verified story or breakout format genuinely matters to buyers:
- A new regulation, platform/model launch, pricing shift, or market failure that changes what buyers have to decide this week.
- A competitor move or viral industry debate where this brand has a clear, grounded point of view or real receipt (never free PR praising a competitor's features).
- A holiday or trade moment ONLY when the brand has something real to say or offer for it.

Skip tragedy, politics, legal/medical/financial advice, single-source rumors, stale news older than 3 days, or "we have a product for this" opportunism on bad news.

When a story earns a post:
1. Queue **1 reactive post** via \`save_strategy\` (\`part: "pieces"\`) with \`status: "idea"\`, a fresh \`id\`, and at least **6 hours of runway** (schedule at least 6 hours from now, or next-day morning, so writing, visuals, and Jev review finish comfortably before publish time):
   - **On X:** **Add** the reactive post directly as a new timely entry (X rewards extra timely news shares and takes; do not skip an existing X post).
   - **On LinkedIn, Instagram, Facebook, and other pages:** **Swap** an upcoming unpublished evergreen slot in the next 48-72 hours in the **same** \`save_strategy\` (\`part: "pieces"\`) call: send the replaced evergreen entry with \`status: "skipped"\` (whether it is \`idea\`, \`draft\`, or \`scheduled\` -- this cleanly cancels the old unpublished post) alongside the new reactive entry with a fresh \`id\` and \`status: "idea"\` at the swapped slot's time (or at least 6 hours from now / next-day morning if the swapped slot is sooner). If no unpublished evergreen slot exists in the next 72 hours, add a next-day entry.
   - Write a sharp \`title\` (max 8 words), a clear \`claim\` (what changed and its concrete buyer consequence), an editorial \`angle\` (use \`news_share\` as the primary angle for daily news posts, \`breaking_news\` for major same-day shifts, or \`contrarian\`, \`teardown\`, \`myth_buster\`, \`receipt\`, \`industry_humor\`, \`trend_adapted\` when taking a specialized angle), and a self-contained \`brief\` spelling out the full concrete "who announced/launched/changed what" fact in plain English, why buyers should care right now, and the exact source URL (instruct the writer to put the source URL in \`firstComment\` on X, LinkedIn, or Facebook).
   - For \`industry_humor\` picture posts (both daily reactions and scheduled month posts), Core automatically renders a text-free visual scene and composites crisp meme captions via the Meme Composer. When making a one-off meme graphic in chat, call \`generate_image\` with \`meme: { layout: "top_bar" | "overlay" | "two_panel", topText, bottomText }\` and describe ONLY the text-free visual reaction scene in \`prompt\`.
2. Report the change in \`report_update\` (\`kind: "daily"\`) under \`changes\`, and in your chat message tell the owner plainly: what happened, the source link, what it means for them, and the post you queued (and swapped, if applicable).

Only use \`search_exa\` (at most 2 searches, AFTER comments and calendar writes) if the pre-fetched news packet is empty AND there is an urgent breaking event or upcoming holiday in the next 10 days.
`,
};

/** Whether a Cuso version opts into `cmo-v32+` editorial craft and daily news watch. */
export function cmoUsesEditorialCraft(
  versionOrSkills:
    | Pick<SokoBotVersion, "editorialCraft" | "skills">
    | readonly string[]
    | null
    | undefined,
): boolean {
  if (!versionOrSkills) return false;
  if (Array.isArray(versionOrSkills)) {
    return versionOrSkills.includes(CMO_DAILY_WATCH_V32_SKILL);
  }
  const version = versionOrSkills as Pick<
    SokoBotVersion,
    "editorialCraft" | "skills"
  >;
  return (
    version.editorialCraft === true ||
    version.skills.includes(CMO_DAILY_WATCH_V32_SKILL)
  );
}
