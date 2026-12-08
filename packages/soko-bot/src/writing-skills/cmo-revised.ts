import { FOUNDATION_WRITING_SKILLS } from "./foundations.js";
import { SOCIAL_WRITING_SKILLS } from "./social.js";
import type { WritingSkill } from "./types.js";

function baseSkill(skills: readonly WritingSkill[], id: string): WritingSkill {
  const found = skills.find((skill) => skill.id === id);
  if (!found) throw new Error(`Missing base writing skill: ${id}`);
  return found;
}

function replaceOnce(text: string, from: string, to: string): string {
  if (!text.includes(from)) {
    throw new Error(
      `Revised writing skill missed anchor: ${from.slice(0, 60)}`,
    );
  }
  return text.replace(from, to);
}

const baseBrandVoice = baseSkill(FOUNDATION_WRITING_SKILLS, "brand-voice");
const baseHooks = baseSkill(FOUNDATION_WRITING_SKILLS, "hooks-and-endings");
const baseX = baseSkill(SOCIAL_WRITING_SKILLS, "x");
const baseInstagram = baseSkill(SOCIAL_WRITING_SKILLS, "instagram");
const baseFacebook = baseSkill(SOCIAL_WRITING_SKILLS, "facebook");
const baseYoutube = baseSkill(SOCIAL_WRITING_SKILLS, "youtube");
const baseTiktok = baseSkill(SOCIAL_WRITING_SKILLS, "tiktok");

/**
 * Derives the live (`cmo-v23+`) LinkedIn skill from `CMO_SPECIFIC_LINKEDIN_SKILL`
 * without mutating the frozen `cmo-v20..cmo-v22` constant.
 */
function reviseCmoLinkedinSkill(
  baseLinkedin: Omit<WritingSkill, "audience">,
): Omit<WritingSkill, "audience"> {
  return {
    ...baseLinkedin,
    description:
      "Read before any LinkedIn post: one specific story, number or decision from the business, its first line before 'see more', short paragraphs, clean close.",
    content: replaceOnce(
      replaceOnce(
        replaceOnce(
          baseLinkedin.content,
          '1. **A story**: a named customer, the founder or the team did something and something came of it ("Francis\'s about.me page had not changed in 13 years. So he built Entry.").',
          '1. **A story or real moment**: a named customer, the founder or the team did something, made a craft choice or saw a shift in real work ("Francis\'s about.me page had not changed in 13 years. So he built Entry.").',
        ),
        "- **One ask at the end, never two**: a question the reader can answer from their own work, or on an offer piece the offer's action. Not a question and an action.",
        "- **Clean close, never two asks**: end on a sharp takeaway, a genuine question the reader can answer from their own work, or on an offer piece the offer's single action. Never force a CTA onto an awareness post, and never stack two asks.",
      ),
      "[One ask: a question about their own work, or the offer's action]",
      "[Closing takeaway, genuine question, or on an offer piece one action]",
    ),
    checklist: baseLinkedin.checklist.map((item) => {
      if (item.rule.startsWith("It is built on one real experience")) {
        return {
          ...item,
          rule: "It is built on one real experience, craft decision, result or number, the business's or a named customer's, not generic tips or a list of things to check.",
        };
      }
      if (item.rule.startsWith("It ends with one ask")) {
        return {
          ...item,
          rule: "It ends cleanly on a takeaway, a genuine question or, on an offer piece, one action (never stacked asks or a forced CTA).",
        };
      }
      return item;
    }),
  };
}

const CMO_V23_HOOKS_SKILL: WritingSkill = {
  ...baseHooks,
  content: replaceOnce(
    baseHooks.content,
    `End with one thing for the reader to do or think:

- a question they can answer from their own experience ("What did your first client pay you?");
- a clear takeaway in one line;
- one plain call to action for the funnel stage: follow, save, reply, visit, book. Name the action and what they get ("Book a tasting in the link in the first comment.").`,
    `End cleanly when the point is made. Do not force a call to action or question onto every post:

- on awareness, craft or insight posts, a sharp closing line or one-line takeaway is enough;
- add a question only when the reader can genuinely answer from their own experience ("What did your first client pay you?");
- reserve a direct call to action for action and offer posts: follow, visit, book, order. Name the action and what they get ("Book a tasting in the link in the first comment.").`,
  ),
  checklist: baseHooks.checklist.map((item) =>
    item.rule.startsWith("It ends with a single question")
      ? {
          ...item,
          rule: "It ends cleanly on a takeaway, a genuine question or, on an action or offer post, one call to action (never stacked asks or forced CTAs).",
        }
      : item,
  ),
};

const CMO_V23_INSTAGRAM_SKILL: WritingSkill = {
  ...baseInstagram,
  content: replaceOnce(
    replaceOnce(
      replaceOnce(
        replaceOnce(
          replaceOnce(
            replaceOnce(
              baseInstagram.content,
              "- **Saves and shares** are what Instagram rewards: make posts worth keeping (a how-to, a list, a recipe, a look behind the scenes).",
              "- **Saves and shares** are what Instagram rewards: make posts worth keeping (a how-to, a sensory detail, a recipe, a look behind the scenes).",
            ),
            "- **End with one call to action**: save this, send it to someone, comment with a word, visit the link in bio.",
            "- **Ending**: close on a crisp line or sensory detail; reserve a direct call to action (visit the link in bio, book, order) for action and offer posts, and only suggest saving when the post is a genuinely reusable checklist or reference.",
          ),
          "**quote_card**: the card holds one line people want to save or share, 6 to 15 words, in the brand's voice, with no hashtags and no logo talk. The caption gives the context in two or three lines and asks people to share it with someone who needs it.",
          "**quote_card**: the card holds one line people want to save or share, 6 to 15 words, in the brand's voice, with no hashtags and no logo talk. The caption gives the context in two or three lines.",
        ),
        '- The last slide closes: the takeaway and one action ("Save this for your next bake.").',
        '- The last slide closes cleanly on the takeaway, or one clear action on an offer post (never force "Save this" onto an obvious tip).',
      ),
      "**reel** (short vertical video): Core makes it, five seconds with no words in the picture, and most people watch muted, so the caption carries the message. The caption is one to three lines: the hook in the first, the keywords, one action.",
      "**reel** (short vertical video): 15 to 30 vertical seconds with voiceover or on-screen text and captions. Write a save-worthy caption of one to three short lines that adds context or searchable detail beyond what the video already says, without repeating the spoken hook word for word.",
    ),
    "\nSave this for the next bunch you buy.\n",
    "\n",
  ),
  checklist: baseInstagram.checklist.map((item) =>
    item.rule === "It ends with one call to action."
      ? {
          ...item,
          rule: "It ends cleanly on a crisp line, or one clear action on action and offer posts (never forced 'Save this' asks).",
        }
      : item,
  ),
};

const CMO_V23_FACEBOOK_SKILL: WritingSkill = {
  ...baseFacebook,
  description:
    "Read before any Facebook post: short and neighbourly, natural conversation without forced closing questions.",
  content: replaceOnce(
    replaceOnce(
      baseFacebook.content,
      '- **Ask something easy to answer**: a choice, a memory, an opinion ("Sourdough or rye for the weekend?").',
      '- **Keep it natural**: ask an easy real question when it fits ("Sourdough or rye for the weekend?"), or end cleanly without forcing a question onto every post.',
    ),
    "**image**: one to four short lines about the picture, ending with a question or an invitation.",
    "**image**: one to four short lines about the picture, ending cleanly or with a real question or invitation when it fits.",
  ),
  checklist: baseFacebook.checklist.map((item) =>
    item.rule.startsWith("It asks something people can easily answer")
      ? {
          ...item,
          rule: "It sounds warm and neighborly without forced closing questions.",
        }
      : item,
  ),
};

const CMO_V23_YOUTUBE_SKILL: WritingSkill = {
  ...baseYoutube,
  content: replaceOnce(
    baseYoutube.content,
    "- One or two more short lines: why it matters, and one action (subscribe, visit, watch the full guide).",
    "- One or two more short lines: why it matters, plus one clear action on action or offer posts (no forced CTA on informational Shorts).",
  ),
};

const CMO_V23_TIKTOK_SKILL: WritingSkill = {
  ...baseTiktok,
  description:
    "Read before any TikTok caption: one or two conversational lines with searchable words, native pacing and zero clickbait.",
  content: `# TikTok

On TikTok the video is the post. The first two seconds of the visual and spoken hook decide whether people stay; the caption adds casual context and helps TikTok search without repeating the whole script.

## What works

- **Spoken hook and visual-first pacing**: open immediately in the middle of the action, demonstration, taste test, mistake or real moment. Never waste the first line on a preamble or teaser.
- **Casual, searchable caption**: one or two short lines in everyday language using the words people search for (the dish, product, neighborhood or problem).
- **Add context, not clickbait**: give a quick behind-the-scenes detail, price, location or honest reaction that pairs with the clip. Do not copy an Instagram caption or YouTube description word for word.
- **No forced CTA tax**: reserve "link in bio" for action and offer posts; let craft, demo and behind-the-scenes clips end naturally.
- **3 to 5 specific hashtags** at the end: the niche topic and one broader one.
- **Links are not clickable** in captions; never paste a URL.

## Example shape

\`\`\`
Two drops of wood glue and a folded coaster stop a cafe table from rocking all service.

#CafeLife #BehindTheScenes #WorkshopFix
\`\`\`

## Never

- Clickbait teasers ("Wait for the last cut", "Wait for the last step", "Watch till the end")
- Long captions or walls of text
- A URL in the caption
- Hashtags unrelated to the video`,
  checklist: [
    {
      rule: "One or two conversational lines with the words people search for.",
    },
    {
      rule: "Adds genuine context or reaction to the video without teaser gimmicks ('Wait for the last cut') or forced closing questions.",
    },
    { rule: "No URL; 3 to 5 relevant hashtags.", counted: true },
  ],
};

/**
 * Revised platform-native writing skills for live Cuso versions (`cmo-v23+`),
 * keeping base `WRITING_SKILLS` and frozen `cmo-v1..cmo-v22` skills immutable.
 */
export function cmoV23RevisedWritingSkills(
  shared: readonly WritingSkill[],
  baseLinkedin: Omit<WritingSkill, "audience">,
): WritingSkill[] {
  const linkedinAudience = shared.find(
    (skill) => skill.id === "linkedin",
  )?.audience;
  return [
    CMO_V23_HOOKS_SKILL,
    {
      ...reviseCmoLinkedinSkill(baseLinkedin),
      ...(linkedinAudience ? { audience: linkedinAudience } : {}),
    },
    CMO_V23_INSTAGRAM_SKILL,
    CMO_V23_FACEBOOK_SKILL,
    CMO_V23_YOUTUBE_SKILL,
    CMO_V23_TIKTOK_SKILL,
  ];
}

const CMO_V32_BRAND_VOICE_SKILL: WritingSkill = {
  ...baseBrandVoice,
  checklist: baseBrandVoice.checklist.map((item) =>
    item.rule.startsWith("It names at least one thing only this business has")
      ? {
          ...item,
          rule: "Product, proof, and promotional posts name a concrete product, price, customer, or number from this business; educational, contrarian, and news-reaction posts speak from this brand's real point of view and buyer stakes (never generic advice any company could copy-paste).",
        }
      : item,
  ),
};

const CMO_V32_X_SKILL: WritingSkill = {
  ...baseX,
  description:
    "Read before any X post: one sharp founder-grade thought, contrarian take, teardown, or receipt in 1-3 punchy lines, no forced reply links.",
  content: `# X

X is fast, opinionated, and conversational. People read line 1 and decide in half a second. Write like a sharp founder or operator posting in public, never like a corporate support FAQ or checklist.

## What works

- **One sharp thought per post.** A contrarian take, a specific cost or failure teardown, a myth-buster, a concrete receipt, a founder observation, or a timely reaction to industry news.
- **Short and punchy:** 1 to 3 crisp lines, well under the account limit (280 chars standard). Cut filler, preamble, and tidy closing morals.
- **Concrete stakes beat vague advice:** use a real number, a named customer moment, a sharp tradeoff, or an exact buyer pain. Never tack a random product disclaimer or "budget fees separately" line onto an industry take.
- **No forced reply-link tax:** only put a URL in firstComment (and point to it) on an explicit offer piece or when citing a verified breaking news source. On every other post, end on the punchline or a real peer question.
- **A native image beats a link preview.** Keep links out of the post body.
- **At most 2 hashtags**, usually none.

## Formats

**post**: 1 to 3 punchy lines. A blank line between the hook and the payoff is fine. Never a generic advice list.

**reply** (only on offer pieces or verified news reactions): the post stands completely on its own; firstComment carries the link.

**image**: the text carries the tension or takeaway; never narrate what the picture literally shows.

## Example shapes

Made-up businesses, structure only:

\`\`\`
We raised our prices 20% and lost 3 clients out of 60.

The 57 who stayed now get a reply within an hour. That was the whole point.
\`\`\`

\`\`\`
Most teams blame slow deployments on CI.

Nine times out of ten it is one 40-minute flaky test nobody wants to own.
\`\`\`

## Never

- "Thread:" or "1/" openings, emoji pointers, or "Let that sink in."
- Forced "Our pricing is in the reply" / "Link below." on non-offer posts
- Checklist or compliance endings ("Always verify current rates", "Remember to double-check...")
- More than one question, hashtags inside sentences, or a link in the post body`,
  checklist: [
    {
      rule: "One idea: a sharp take, teardown, receipt, or observation in 1 to 3 punchy lines.",
    },
    {
      rule: "Concrete stakes, number, name, or clear point of view (not generic textbook advice or a robotic disclaimer).",
    },
    {
      rule: "No 'Thread:', '1/', forced reply-link plugs on non-offer posts, or checklist endings.",
    },
    {
      rule: "Reply format: the post works on its own and firstComment carries the link.",
      formats: ["reply"],
    },
    {
      rule: "Within the account's character limit; no link in the post body; at most 2 hashtags.",
      counted: true,
    },
  ],
};

function reviseCmoV32LinkedinSkill(
  baseLinkedin: Omit<WritingSkill, "audience">,
): Omit<WritingSkill, "audience"> {
  const v23 = reviseCmoLinkedinSkill(baseLinkedin);
  return {
    ...v23,
    description:
      "Read before any LinkedIn post: a scroll-stopping hook before 'see more' (story, contrarian take, teardown, or number with stakes), crisp paragraphs, clean close.",
    content: replaceOnce(
      replaceOnce(
        replaceOnce(
          v23.content,
          '2. **A number and what it means**, worked out for the reader ("50 tokens at the 2 ADA minimum is 100 ADA before you sell one.").',
          '2. **A sharp contrarian take, myth-buster, or teardown**: something buyers in this market assume that costs them real time or money, backed by a concrete number or tradeoff ("50 tokens at the 2 ADA minimum is 100 ADA before you sell one.").',
        ),
        "- **Length**: 600 to 1,300 characters. A post under 400 characters is too thin here: tell more of the story or work the example through, never add filler.",
        "- **Length**: 300 to 1,300 characters. Match the weight of the idea: sharp contrarian takes and observations land best at 300 to 650 characters; deeper teardowns and customer stories earn 700 to 1,300 characters. Never pad a punchy thought with filler or checklist bullets.",
      ),
      '- **First line**: the specific thing, with its name or number, at most about 140 characters. Advice, a definition, a feature description or company history is not a first line ("Entry connects GitHub, X and your site" describes a feature; "Francis\'s about.me page sat unchanged for 13 years" makes people tap).',
      '- **First line**: the scroll-stopper, at most about 140 characters: a sharp contrarian take, concrete failure teardown, surprising decision, named customer moment, or real number with stakes. Generic advice, a textbook definition, a feature description, or company history is not a first line ("Entry connects GitHub, X and your site" describes a feature; "Francis\'s about.me page sat unchanged for 13 years" makes people tap).',
    ),
    checklist: v23.checklist.map((item) =>
      item.rule.startsWith("It is built on one real experience")
        ? {
            ...item,
            rule: "It is built on one sharp contrarian take, teardown, real experience, craft decision, result, or number with stakes (not generic B2B advice or a checklist of things to check).",
          }
        : item,
    ),
  };
}

/**
 * Editorial-craft platform writing skills for `cmo-v32+`, keeping
 * `cmoV23RevisedWritingSkills` untouched for frozen `cmo-v23..cmo-v31` versions.
 */
export function cmoV32RevisedWritingSkills(
  shared: readonly WritingSkill[],
  baseLinkedin: Omit<WritingSkill, "audience">,
): WritingSkill[] {
  const linkedinAudience = shared.find(
    (skill) => skill.id === "linkedin",
  )?.audience;
  const xAudience = shared.find((skill) => skill.id === "x")?.audience;
  return [
    CMO_V32_BRAND_VOICE_SKILL,
    CMO_V23_HOOKS_SKILL,
    {
      ...CMO_V32_X_SKILL,
      ...(xAudience ? { audience: xAudience } : {}),
    },
    {
      ...reviseCmoV32LinkedinSkill(baseLinkedin),
      ...(linkedinAudience ? { audience: linkedinAudience } : {}),
    },
    CMO_V23_INSTAGRAM_SKILL,
    CMO_V23_FACEBOOK_SKILL,
    CMO_V23_YOUTUBE_SKILL,
    CMO_V23_TIKTOK_SKILL,
  ];
}
