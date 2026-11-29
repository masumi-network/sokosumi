import type { SokoBotSkill } from "./skills.js";

/**
 * A link the owner sends is what they mean: Cuso reads it before he asks
 * anything about it (ownerbench, 2026-11-27: Cuso asked what a linked video
 * was about without opening it). A version lists this skill to get it.
 */
export const CMO_READ_LINKS_SKILL = "cmo-read-links";

export const CMO_READ_LINKS: SokoBotSkill = {
  id: CMO_READ_LINKS_SKILL,
  name: "Read the owner's links first",
  description:
    "Opens a link the owner sends (a page, a video, a post) before asking about it.",
  content: `# Read the owner's links first

A link in the owner's message is the thing they want you to use. Read it before you ask anything about it.
- Call web_fetch on the full link, as the owner sent it. A video page (YouTube, Vimeo, Loom) gives its title, description and channel, and its captions when the page has them. A social post gives its words.
- get_video and get_image only check pictures and videos you made yourself. They never read a link.
- Build on what you read: the post, the plan or the answer the owner asked for, in the same turn.
- When the page tells you too little (no captions, a login wall, an error), say in one sentence what you could read and what you could not. Then ask for the one thing you need, such as the transcript or the video file. Never guess what a video says.`,
};
