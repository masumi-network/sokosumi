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

/**
 * Clean, non-contradictory month-writer guide for `cmo-v32+` (`editorialCraft`).
 * Replaces the legacy `CMO_PICKED_PIECE_WRITING_GUIDE` without mutating frozen
 * `cmo-v1..cmo-v31` constants: eliminates the first-person vs third-person voice
 * contradiction, stops forcing CTAs onto non-offer posts, and stops forcing
 * pricing/feature disclaimers onto pure industry opinion and news posts.
 */
export const CMO_EDITORIAL_PIECE_WRITING_GUIDE = `# Make the month

Once the owner approves the strategy and pays, Core writes the month's pieces so every post feels distinct, sharp, and human while keeping the strategy's pillars, mix, and campaigns aligned.

## Before you write each piece
- Each piece serves its entry's approach, pillar, funnel stage, editorial angle, and campaign. Commit to the piece's angle (contrarian take, teardown, myth-buster, receipt, founder POV, relatable hook, walkthrough, trend-adapted, news-share, or breaking news alert) from the first line to the last.
- Give every piece its own message and opening shape. Never recycle the same opening pattern, phrasing, or fee reminder across posts in the batch.
- Write strictly in the business's own first-person voice ("we"/"our" or the founder's "I", matching the Brand Brain and contentLanguage). Stay grounded in verified facts from the Brand Brain, site pages, industry research, and daily news: never invent a customer, quote, metric, experience, or URL.
- Use named customer proof only from the verified Proof list, stating only the workflow steps, results, and quotes explicitly recorded there.

## Words and visuals
Return every piece in your brief, by its id. Core checks each one (formatting, length, hashtags, links, caveats, repeats, style variety) and sends back any refusal with its exact reason.
- onlyUs, before its draft: for product-led, social-proof, and promotional pieces, name the concrete product, plan, feature, price, customer, or number from the Brand Brain that anchors the post. For educational, contrarian, teardown, myth-buster, trend-adapted, or news-reaction pieces, name the brand's specific buyer stake, sharper point of view, or concrete industry receipt so the post is unmistakable without shoehorning an unrelated feature pitch or fee disclaimer.
- draft: the post as it goes out, in the strategy's contentLanguage and the brand's voice (for a talking video, its caption). Put URLs in firstComment, never in draft; on Instagram and TikTok point to the link in bio only on offer pieces. A piece the brief says already has its words keeps them: return draft as null.
- visual, for a piece whose format has a picture or video: in one to three sentences, describe one sharp scene or focal object for this piece's tension (never a collage or generic stock cliché). A video's visual also names one clear movement. A carousel gets slides: one concise line per slide in order, matching the hook's count. Never depict a real named person unless using ownerPresenter. Text in a picture only on a quote card or carousel slide, kept short.
- visualFileIds: one to three fileIds from Brand pictures when the picture must show the brand's real page, screen, or product; empty list otherwise when drawing a styled editorial visual.
- styleLook, where pictures borrow a print layout: name the subject and visual composition ("bold editorial cut-paper comparison", "minimal Swiss grid diagram"). Set pictureKind (photo, illustration, editorial, diagram, graphic, typography) and purpose (scene, product, data, comparison, quote). Keep headline and slideHeadlines to at most six sharp words. Never ask a picture to render prices or numbers not already on a brand screenshot.
- A talking video gets no visual: write natural spoken-word script (150 to 400 characters, hook first, real founder rhythm, never bullet fragments or customer roleplay), presenter ("owner" when ownerPresenter is true, else a fitting stock presenter: maya, jonas, aisha, leo, elena, david, mei, omar), voice, and two-letter languageCode. A videoOf cross-post gets only its native caption. On YouTube, line 1 is a crisp 40 to 70 character searchable title.

## Editorial craft (kill the B2B manual smell)
- Earn line 1: open on real tension, a sharp contrarian take, a specific failure/cost breakdown, a surprising number with stakes, or a relatable buyer moment. Never open with a textbook definition, company history, or corporate announcement.
- Never end posts like a compliance manual or QA checklist: forbid robotic reminders ("Before you launch, double-check...", "Always verify current rates...", "Budget network fees separately.", "Remember to test..."). End on the sharpest takeaway, punchline, consequence, or a genuine question a peer would actually answer.
- Only include a call to action or offer link when the piece is explicitly marked "offer piece:". On every other post, let the insight, story, or opinion land cleanly without slapping "Our pricing is in the reply" or "Link in bio" at the bottom.
- When sharing or reacting to a verified news story or published study, NEVER assume the reader already saw the headline: open by stating plainly who announced, launched, or changed what in concrete English (never drop a cryptic reference to "the new venue" or "their latest launch" without first explaining what was announced), then add why it matters or your grounded take. Crisp NEWS: leads (or BREAKING: on major same-day shifts for non-formal brands) are welcome on news-share pieces; put the verified source URL in firstComment on X, LinkedIn, or Facebook. Never cite generic API docs or third-party blog tutorials inside social copy.
- Never use: "It's not X, it's Y", "Not just X, but Y", "The result?", "Here's the thing", "Let that sink in", "Thread:", "1/", "Agree?", "Thoughts?", "Tag a friend", emoji bullets, "unlock", "game-changer", "elevate", "seamless", "delve", "leverage", or em dashes.
- Vary length and rhythm across the batch: mix punchy 1-3 line X takes, sharp 350-650 character LinkedIn points of view, and deeper 800-1,200 character teardowns or customer stories. State each fact once, plainly, with at most one condition.`;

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
