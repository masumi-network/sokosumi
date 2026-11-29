import type { SokoBotSkill } from "./skills.js";

/**
 * Launch and feature videos, plus stills, of the brand's own product UI on a
 * tilted 3D plane, made by Core from a public page of the brand's site.
 * Adapted from ui-perspective-shots by pritamux (MIT,
 * github.com/pritamux/ui-perspective-shots, commit 907a4b54cd). A version
 * lists this skill to plan such pieces; no live version does, so merging it
 * changes no Cuso.
 */
export const CMO_UI_SHOTS_SKILL = "cmo-ui-shots";

/** Whether a Cuso version plans UI perspective videos of the brand's product. */
export function cmoMakesUiShots(skills: readonly string[]): boolean {
  return skills.includes(CMO_UI_SHOTS_SKILL);
}

export const CMO_UI_SHOTS: SokoBotSkill = {
  id: CMO_UI_SHOTS_SKILL,
  name: "UI perspective shots",
  description:
    "Plans a launch or feature video, and stills, of the brand's own product UI on a tilted plane, which Core films from a public page of its site.",
  content: `# UI perspective shots

Adapted from ui-perspective-shots by pritamux (MIT).

Core can film the brand's real product screen on a tilted 3D plane, with depth of field and light falloff: one video and up to eight stills from the same page. The product's own interface is the subject; the camera makes it feel filmed, not screenshotted.

**When it fits:** a product with a web interface (software, an app, an online shop's own pages), and a launch, a new feature, an announcement or a "how it works" piece. Not for a café, a craft business or anything whose product is not on a screen; not for a page that needs a login.

**What you write on the piece** (its visual), so Core can film it:
- The page: one address on the brand's own site, public, as the site shows it. Never a competitor's page, never a page behind a login, never a page with someone's personal data.
- The subject: the element the shot is about, by the text it shows ("the Approve button", "the pricing table") or its section. The camera's focus sits on it.
- The move, one per shot:
  - standard: the page tilted back about 55°, still; for a feed, a table or a record.
  - truck: a slow sideways pan across a long value, a row or a table's columns.
  - arc: a slow turn around the subject, at most 40° in five seconds.
- Up to three shots, three to five seconds each.

**Rules from the original skill that keep the shots good:**
- One move per shot. Never pan and push in at once; never hold, glide, hold.
- The subject sits in the middle of the frame, at 40 to 60% of its height, and the page fills at least three of the four edges.
- The page is filmed as it is. If the site shows something broken (a cut-off label, an empty panel), say so to the owner as a site problem instead of hiding it.

Core films each network's shape itself: 9:16 for Reels, TikTok and Shorts; 16:9 for YouTube, LinkedIn and X; 4:5 or 1:1 for feed stills. The stills become the pictures of the piece's carousel or image posts.`,
};
