import { writingSkillsForChannels } from "@sokosumi/soko-bot";
import {
  clipSocialPostText,
  SOCIAL_POST_TEXT_LIMITS,
  type SocialPostProvider,
} from "@sokosumi/utils";

const SOUNDS_HUMAN =
  "Sound like a person, not a press release: no em dashes, no 'game-changer', 'unlock', 'elevate', 'seamless' or 'in today's fast-paced world', no row of emoji.";

function writingGuide(provider: SocialPostProvider): readonly string[] {
  // The brand voice lives in CMO's Brand Brain, which other bots do not have.
  const skills = writingSkillsForChannels([provider]).filter(
    (skill) => skill.id !== "brand-voice",
  );
  return [
    ...skills.flatMap((skill) => skill.checklist.map((rule) => rule.rule)),
    SOUNDS_HUMAN,
  ];
}

/**
 * How a good post reads on each network, for the bot to read before it
 * drafts: the checklists of the writing skills, which CMO's evaluator also
 * holds each made piece to.
 */
export const SOCIAL_POST_WRITING_GUIDES = Object.fromEntries(
  (Object.keys(SOCIAL_POST_TEXT_LIMITS) as SocialPostProvider[]).map(
    (provider) => [provider, writingGuide(provider)],
  ),
) as Record<SocialPostProvider, readonly string[]>;

const MAX_HASHTAGS = {
  x: 2,
  linkedin: 3,
  facebook: 3,
  instagram: 5,
  tiktok: 5,
  youtube: 5,
} as const satisfies Record<SocialPostProvider, number>;

const MARKDOWN: readonly { pattern: RegExp; label: string }[] = [
  { pattern: /\*\*[^*\n]+\*\*|__[^_\n]+__/, label: "**bold**" },
  { pattern: /^#{1,6}\s/m, label: "# headings" },
  {
    pattern: /\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)/,
    label: "[label](url) links",
  },
  { pattern: /`[^`\n]+`/, label: "`code`" },
];

/** Inflated expressions and filler openers the natural-voice skill cuts. */
const INFLATED_COPY: readonly { pattern: RegExp; problem: string }[] = [
  {
    pattern:
      /\b(?:enables|allows|empowers) (?:you|users|teams|businesses|customers) to\b/i,
    problem: 'inflates a plain expression ("enables you to"): say "you can"',
  },
  {
    pattern:
      /\bit(?:['’]s| is) (?:worth noting|important to note)\b|\bneedless to say\b|\bin today['’]?s (?:world|landscape|digital age)\b/i,
    problem:
      'opens with filler ("It\'s worth noting", "In today\'s world"): get straight to the point',
  },
];

/** What a reply or post says in a roundabout way, for the bot to rewrite. */
export function inflatedCopyProblems(text: string): string[] {
  return INFLATED_COPY.filter(({ pattern }) => pattern.test(text)).map(
    ({ problem }) => problem,
  );
}

/** Lines that make a post read like AI or an ad, with what to tell the bot. */
const BANNED_COPY: readonly { pattern: RegExp; problem: string }[] = [
  ...INFLATED_COPY,
  {
    pattern: /\bit'?s not [^.,;]{1,40}, it'?s\b/i,
    problem: "uses \"it's not X, it's Y\"",
  },
  {
    pattern: /\bnot just\b[^.!?\n]{1,40}\bbut\b/i,
    problem: 'uses "not just X, but Y"',
  },
  {
    pattern:
      /\b(game[- ]changer|unlock|elevate|seamless|say goodbye to|reimagined|in today's fast-paced world|delve|leverag(e|es|ing))\b/i,
    problem:
      "uses a stock phrase (game-changer, unlock, elevate, seamless, say goodbye to, reimagined, delve, leverage)",
  },
  {
    pattern:
      /\b(excited to announce|revolutioniz(?:e|es|ed|ing)|the future is here)\b/i,
    problem:
      'uses press-release hype ("excited to announce", "revolutionize", "the future is here")',
  },
  {
    pattern: /\b(agree|thoughts)\?\s*$/im,
    problem: 'ends on engagement bait ("Agree?", "Thoughts?")',
  },
  {
    pattern: /\btag (a friend|someone|a mate)\b/i,
    problem: "asks people to tag someone, which networks treat as bait",
  },
  {
    pattern:
      /(^|[.!?:;]\s+)(like|share|comment|repost)( (this|it|below|the post|this post))? if\b/im,
    problem:
      'asks for a like, share or comment in exchange ("Like if you agree"), which networks treat as bait',
  },
  {
    pattern: /🧵|^\s*(a )?thread:/im,
    problem: 'labels itself ("Thread:", 🧵) instead of opening with the point',
  },
  {
    pattern: /^\s*1\/\s/m,
    problem:
      'opens with a thread number ("1/") instead of leading with the point',
  },
  {
    pattern: /^\s*(?:hook|cta|caption|slide\s*\d+)\s*:/im,
    problem:
      'leaks a prompt label ("Hook:", "CTA:", "Caption:", "Slide 1:") into the post text',
  },
  { pattern: /—/, problem: "has an em dash" },
  {
    pattern:
      /\b(check|read|compare|see)\b[^.!?\n]{0,50}\b(?:product page|(?:the|for|full|more|product)\s+details|product information)\b/i,
    problem:
      "tells people to check the details instead of giving one: name the product, its price or a real detail of the business",
  },
  {
    pattern: /\b(vary|varies) by (style|product|item|region|size)\b/i,
    problem:
      'hedges ("varies by style"): say what is true for the product in the post, or leave it out',
  },
];

/** Lines that start with an emoji before an emoji-bulleted post is flagged. */
const MAX_EMOJI_LINES = 2;
const EMOJI_START = /^\s*\p{Extended_Pictographic}/u;
/** Consecutive one-sentence paragraphs before a post reads as broetry. */
const MIN_BROETRY_PARAGRAPHS = 6;
const BROETRY_LINE_CHARS = 90;
const HASHTAG_ONLY_LINE = /^(?:#[\p{L}\p{N}_]+\s*)+$/u;

function isSingleShortSentence(paragraph: string): boolean {
  return (
    !paragraph.includes("\n") &&
    !/[.!?]\s+\S/.test(paragraph) &&
    paragraph.length <= BROETRY_LINE_CHARS
  );
}

/** Six or more consecutive short one-sentence paragraphs read as broetry. */
function isBroetry(text: string): boolean {
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph && !HASHTAG_ONLY_LINE.test(paragraph));
  let run = 0;
  for (const paragraph of paragraphs) {
    run = isSingleShortSentence(paragraph) ? run + 1 : 0;
    if (run >= MIN_BROETRY_PARAGRAPHS) return true;
  }
  return false;
}

/** Phrases that qualify a fact instead of stating it. */
const CAVEATS = [
  /\bdepends? on\b/i,
  /\b(can|may|might) (differ|vary|change)\b/i,
  /\bnot every\b/i,
  /\b(confirm|check|verify) (the |its |their |your )?(current|latest)\b/i,
  /\bdoes not (make|mean)\b/i,
  /\bsubject to\b/i,
];
/** Caveats one post may hold; a month once hedged every LinkedIn post three times. */
const MAX_CAVEATS = 1;

/** A post that stacks caveats, as a problem; null when it states its facts. */
export function stackedCaveatsProblem(text: string): string | null {
  const found = CAVEATS.map((pattern) => text.match(pattern)?.[0]).filter(
    (match): match is string => Boolean(match),
  );
  return found.length > MAX_CAVEATS
    ? `stacks caveats (${found.map((match) => `"${match}"`).join(", ")}): state each fact once, plainly, with at most one condition`
    : null;
}

const THIRD_PARTY_OUR_METRIC_RE =
  /\bour\s+(?:ai\s+)?(?:clicks|traffic|impressions|visits|sessions|ctr|study|survey|report|benchmark|analysis|data|research|findings)\b/i;

const EXTERNAL_RESEARCH_CITE_RE =
  /\b(?:nine-site|multi-site|\d+-site|search engine land|according to|new study|study\s+(?:by|from|of|tracked|found)|survey\s+(?:by|from|of|found)|report\s+(?:by|from|found)|analysis\s+(?:by|from|of|found)|research\s+(?:by|from|found))\b/i;

function normalizeHost(rawUrl: string | null | undefined): string | null {
  if (!rawUrl?.trim()) return null;
  try {
    return new globalThis.URL(
      /^https?:\/\//i.test(rawUrl.trim())
        ? rawUrl.trim()
        : `https://${rawUrl.trim()}`,
    ).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

function hasExternalSourceUrl(
  text: string | null | undefined,
  brandHost: string | null,
): boolean {
  if (!text || !brandHost) return false;
  for (const [raw] of text.matchAll(LINK)) {
    const clean = raw.slice(0, raw.length - trailingLength(raw));
    const host = normalizeHost(clean);
    if (!host) continue;
    if (host !== brandHost && !host.endsWith(`.${brandHost}`)) return true;
  }
  return false;
}

/**
 * Flags posts or headlines that attach first-person "our" to third-party
 * studies, publisher research, or external metrics (e.g. "Our AI clicks are up"
 * when citing a Search Engine Land multi-site study).
 */
export function thirdPartyFirstPersonProblem(input: {
  text: string;
  headline?: string | null;
  firstComment?: string | null;
  brandWebsiteUrl?: string | null;
  angle?: string | null;
}): string | null {
  const checked = [input.headline, input.text].filter(Boolean).join("\n");
  const match = checked.match(THIRD_PARTY_OUR_METRIC_RE);
  if (!match) return null;
  const brandHost = normalizeHost(input.brandWebsiteUrl);
  const combined = [input.headline, input.text, input.firstComment]
    .filter(Boolean)
    .join("\n");
  const citesExternal =
    input.angle === "news_share" ||
    input.angle === "breaking_news" ||
    EXTERNAL_RESEARCH_CITE_RE.test(combined) ||
    hasExternalSourceUrl(input.firstComment, brandHost) ||
    (brandHost !== null && hasExternalSourceUrl(input.text, brandHost));
  if (!citesExternal) return null;
  return `attributes third-party research or metrics to "our" ("${match[0]}"); attribute external studies and numbers to the named source or publisher instead of "we"/"our"`;
}

const BARE_BULLET_LINE_RE = /^\s*(?:[-•*])\s+/;

/**
 * Flags posts that open directly on a bare bullet list (e.g. glossary bullets)
 * with no human opening hook sentence ahead of bullet 1.
 */
export function bareBulletOpenerProblem(text: string): string | null {
  const firstLine = text.split(/\r?\n/).find((line) => line.trim().length > 0);
  if (!firstLine || !BARE_BULLET_LINE_RE.test(firstLine)) return null;
  return 'starts straight on a bare bullet list without an opening sentence; open with one concrete human line stating the stake before any bullets (and avoid dry "Term: definition" glossary bullets)';
}

/** What a text breaks of the copy rules every bot's writing guide states. */
export function bannedCopyProblems(text: string): string[] {
  const problems = BANNED_COPY.filter(({ pattern }) => pattern.test(text)).map(
    ({ problem }) => problem,
  );
  if (
    text.split("\n").filter((line) => EMOJI_START.test(line)).length >
    MAX_EMOJI_LINES
  )
    problems.push("uses emoji as bullets; start lines with words or '-'");
  if (isBroetry(text))
    problems.push(
      "puts every sentence on its own line; join related sentences into short paragraphs",
    );
  return problems;
}

/** Bold or italic look-alike letters: screen readers spell them, search misses them. */
const FAKE_STYLED_LETTERS = /[\u{1D400}-\u{1D7FF}]/u;
/** A paragraph longer than this is a wall of text on a phone. */
const MAX_PARAGRAPH_CHARS = 400;
/** Networks read as paragraphs, where a wall of text loses people. */
const PARAGRAPH_NETWORKS = new Set<SocialPostProvider>([
  "linkedin",
  "facebook",
  "instagram",
]);

/** The opening words of the first paragraph too long to read on a phone. */
function wallOfText(text: string): string | null {
  const wall = text
    .split(/\n\s*\n/)
    .find((paragraph) => paragraph.trim().length > MAX_PARAGRAPH_CHARS);
  return wall ? wall.trim().split(/\s+/).slice(0, 6).join(" ") : null;
}

const HASHTAG = /(?:^|\s)#[\p{L}\p{N}_]+/gu;
const URL = /https?:\/\/\S+/i;
/** Networks whose captions do not make a URL clickable. */
const UNCLICKABLE_LINKS = new Set<SocialPostProvider>(["instagram", "tiktok"]);
/** Networks that show posts with a link to fewer people. */
const LINK_PENALTY = new Set<SocialPostProvider>(["x", "linkedin", "facebook"]);

/**
 * Where a network takes a post's link: in the first comment where a link in
 * the body costs reach, nowhere where captions show links as plain text, and
 * in the body everywhere else.
 */
export function socialPostLinkPlace(
  provider: SocialPostProvider,
): "body" | "comment" | "none" {
  if (UNCLICKABLE_LINKS.has(provider)) return "none";
  return LINK_PENALTY.has(provider) ? "comment" : "body";
}

/** Explicit comment/reply link pointer ("Link in the first comment.", "Waitlist in the reply.", "Source in the replies."). */
const POINTS_TO_EXPLICIT_COMMENT_LINK =
  /(?<!\byour\s)\b(?:link(?:'s| is)?|source(?:'s| is)?|waitlist(?:'s| is)?)\s+(?:is\s+)?in\s+(?:the\s+)?(?:first\s+)?(?:comments?|repl(?:y|ies))\b/i;
/** "Link below." / "Source below." / "Reply below for the waitlist." — refers to firstComment unless linkInPost places a URL in the body. */
const POINTS_TO_LINK_BELOW =
  /\b(?:(?:the )?(?:link|source) (?:is )?below|reply below for (?:the )?(?:link|waitlist|details|access))\b/i;
/** LinkedIn terminology ("first comment") used on X instead of "reply". */
const X_FIRST_COMMENT_PHRASE = /\bfirst comment\b/i;

const UNLINKED_SIGNUP_CTA_RE =
  /\b(?:join (?:the |our )?waitlist|get on (?:the )?waitlist|leave (?:your |a )?(?:work )?email|claim (?:your |a )?free (?:first )?(?:month|strategy))\b/i;

/**
 * Flags a waitlist or free-signup pitch when neither the post nor firstComment
 * carries an approved destination URL.
 */
const SALES_PITCH_RE =
  /\b(?:see|check|view)\s+(?:our\s+|the\s+)?(?:[\p{L}\p{N}]+\s+)?pricing\b|\b(?:start|open|create|get)\s+(?:with\s+)?(?:a\s+)?free\s+(?:[\p{L}]+\s+){0,2}account\b|\bno\s+(?:monthly\s+)?subscription\b|\bsign\s+up\s+(?:for|today|now|free)\b|\bstart\s+(?:your\s+)?free\s+trial\b/iu;

/**
 * The sales pitch in a post that is not one of the month's offer pieces.
 * NMKR's 2026-12-20 month closed 20 of its first 31 posts with "free
 * account, no monthly subscription, see Studio pricing", which reads as a
 * bot in a feed.
 */
export function offPlanPitchProblem(
  text: string,
  offerAction?: string | null,
): string | null {
  const action = offerAction?.trim() ?? "";
  const pitch =
    text.match(SALES_PITCH_RE)?.[0] ??
    (action.split(/\s+/).length >= 3 &&
    text.toLowerCase().includes(action.toLowerCase())
      ? action
      : null);
  return pitch
    ? `This is not an offer piece, so drop its sales pitch ("${pitch}"). One post a week per network carries the offer; the others end on their own point.`
    : null;
}

export function unlinkedCtaProblem(input: {
  text: string;
  firstComment?: string | null;
  hasOfferLink?: boolean;
}): string | null {
  if (
    input.hasOfferLink ||
    URL.test(input.text) ||
    URL.test(input.firstComment ?? "")
  ) {
    return null;
  }
  if (!UNLINKED_SIGNUP_CTA_RE.test(input.text)) return null;
  return "it pitches joining a waitlist or claiming a free offer, but no approved destination URL or firstComment is attached; keep the post self-contained without an unlinked signup CTA";
}

/**
 * Drops URLs with the words that led into them, so "See pricing at https://…"
 * becomes "See pricing." rather than a sentence ending in "at" (NMKR,
 * 2026-12-20).
 */
function withoutUrls(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      const endedWithUrl = /https?:\/\/\S+[ \t]*$/i.test(line);
      const kept = line
        .replace(
          /[ \t]*(?:\b(?:at|here|via|on)\b[ \t]*)?[:→–—-]?[ \t]*https?:\/\/\S+/gi,
          "",
        )
        .replace(/[ \t]+/g, " ")
        .trimEnd();
      return endedWithUrl && /[\p{L}\p{N}]$/u.test(kept) ? `${kept}.` : kept;
    })
    .join("\n")
    .trim();
}

const YOUTUBE_TITLE_MIN = 40;
const YOUTUBE_TITLE_MAX = 70;
const YOUTUBE_SHORT_TAG_RE = /#shorts?\b/i;

function sentencesOf(text: string): string[] {
  return text
    .replace(/https?:\/\/\S+/gi, "")
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => sentence.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

/**
 * A Shorts title that is one whole line of the video, never the hook glued
 * to the script and cut mid-sentence ("Remote Isn't a Job Ever scroll").
 */
function wholeSentenceTitle(hook: string, script: string): string | null {
  return (
    [hook.trim(), ...sentencesOf(script)].find(
      (candidate) => candidate && !youtubeTitleProblem(candidate),
    ) ?? null
  );
}

export function shortVideoCaption(
  channel: string,
  format: string,
  caption: string,
  hook: string,
  script: string,
  /** cmo-v45: title the Short with one whole sentence, or leave the caption to its checks. */
  options: { wholeSentenceTitle?: boolean } = {},
): string {
  if (!Object.hasOwn(SOCIAL_POST_TEXT_LIMITS, channel)) return caption;
  const provider = channel as SocialPostProvider;
  let tags = 0;
  let text = caption
    .replace(HASHTAG, (tag) => (++tags <= MAX_HASHTAGS[provider] ? tag : ""))
    .trim();
  if (LINK_PENALTY.has(provider) || UNCLICKABLE_LINKS.has(provider)) {
    text = withoutUrls(text) || hook;
  }
  if (
    provider === "youtube" &&
    isYoutubeShortFormat(format) &&
    youtubeTitleProblem(text) &&
    options.wholeSentenceTitle
  ) {
    const title = wholeSentenceTitle(hook, script);
    if (title) text = `${title}\n${text}`;
  } else if (
    provider === "youtube" &&
    isYoutubeShortFormat(format) &&
    youtubeTitleProblem(text)
  ) {
    const opening = [hook, script, text]
      .join(" ")
      .replace(/https?:\/\/\S+/gi, "")
      .replace(/\s+/g, " ")
      .trim();
    const clipped = opening.slice(0, YOUTUBE_TITLE_MAX);
    const end = clipped.lastIndexOf(" ");
    let title =
      end >= YOUTUBE_TITLE_MIN && opening.length > clipped.length
        ? clipped.slice(0, end)
        : clipped;
    if (youtubeTitleProblem(title)) title = title.toLowerCase();
    text = `${title}\n${text}`;
  }
  return clipSocialPostText(text, provider);
}

/**
 * Whether a YouTube post is a YouTube Short (by planned format or explicit
 * `#Shorts` tag), where the 40 to 70 character searchable title gate applies.
 * Ordinary landscape YouTube videos are never forced into Short title bounds.
 */
export function isYoutubeShortFormat(
  format: string | null | undefined,
  body?: string,
): boolean {
  if (format != null) {
    return format === "short" || format === "talking_video";
  }
  return Boolean(body && YOUTUBE_SHORT_TAG_RE.test(body));
}

/**
 * YouTube Shorts take the first non-empty line as the searchable video title:
 * enforce the 40 to 70 character range, no URL in the title, and no ALL CAPS.
 */
export function youtubeTitleProblem(body: string): string | null {
  const title =
    body
      .split(/\r?\n/)
      .find((line) => line.trim().length > 0)
      ?.trim() ?? "";
  if (!title) {
    return "its YouTube title (the first line) is missing; write a searchable 40 to 70 character title";
  }
  if (URL.test(title)) {
    return "its YouTube title (the first line) contains a URL; move links to the description lines below";
  }
  if (title.length < YOUTUBE_TITLE_MIN || title.length > YOUTUBE_TITLE_MAX) {
    return `its YouTube title (the first line) is ${title.length} characters; make it a searchable ${YOUTUBE_TITLE_MIN} to ${YOUTUBE_TITLE_MAX} character title`;
  }
  if (/^\P{Ll}+$/u.test(title) && /\p{Lu}{4}/u.test(title)) {
    return "its YouTube title (the first line) is in ALL CAPS; use normal sentence case";
  }
  return null;
}

/** Instagram shows about this many characters of a caption before "more". */
const INSTAGRAM_VISIBLE_CHARS = 125;
/** YouTube cuts a video title (the post's first line) after this many characters. */
const YOUTUBE_TITLE_CUT = 100;

function firstLine(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .find((line) => line.trim().length > 0)
      ?.trim() ?? ""
  );
}

/**
 * An opening the network cuts before it ends: YouTube's title is the first
 * line and stops at 100 characters, and Instagram shows about 125 before
 * "more". Shorts already hold their title to 40 to 70 characters.
 */
export function cutOpeningProblem(
  provider: SocialPostProvider,
  text: string,
  format?: string | null,
): string | null {
  const line = firstLine(text);
  if (
    provider === "youtube" &&
    !isYoutubeShortFormat(format, text) &&
    line.length > YOUTUBE_TITLE_CUT
  )
    return `its first line is the YouTube title, which YouTube cuts at ${YOUTUBE_TITLE_CUT} characters, and it runs ${line.length}; put a complete title of at most ${YOUTUBE_TITLE_CUT} characters alone on the first line`;
  if (provider !== "instagram") return null;
  const opening = /^.*?[.!?](?=\s|$)/u.exec(line)?.[0] ?? line;
  return opening.length > INSTAGRAM_VISIBLE_CHARS
    ? `its first sentence runs ${opening.length} characters, and Instagram cuts the caption at about ${INSTAGRAM_VISIBLE_CHARS} behind "more"; end the first sentence within ${INSTAGRAM_VISIBLE_CHARS} characters`
    : null;
}

const TEMPLATE_LABEL = /(?:^|[\n.!?]\s*)(you decide|we handle)\s*:/i;

/** cmo-v45: a format's label printed as the post ("You decide:", "We handle:"). */
export function templateLabelProblem(text: string): string | null {
  const label = TEMPLATE_LABEL.exec(text)?.[1];
  return label
    ? `prints the template label "${label}:"; say what the customer decides and what the business does in plain sentences`
    : null;
}

const NAME_TOKEN = /[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu;
/** A token that is part of a link, handle, hashtag or domain, not prose. */
const LINK_EDGE_BEFORE = /[@#./\\:]$/;
const LINK_EDGE_AFTER = /^(?:[./\\][\p{L}\p{N}]|@)/u;

function editDistanceAtMostOne(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  return a.length > b.length
    ? a.slice(i + 1) === b.slice(i)
    : a.slice(i) === b.slice(i + 1);
}

type NameMatch = "exact" | "case" | "variant" | null;

const ALL_CAPS = /^\p{Lu}[\p{Lu}\p{N}]+$/u;
const SENTENCE_START = /(?:^|[.!?:]\s+|\n\s*)$/;

/** How a word of the text matches a word of the brand's name. */
function matchNameWord(token: string, word: string): NameMatch {
  const bare = token.replace(/['’]s$/iu, "");
  // "NMKRs": a plain "s" after an all-caps name is a genitive or plural.
  if (bare === word || (ALL_CAPS.test(word) && bare === `${word}s`))
    return "exact";
  const lower = bare.toLowerCase();
  const wordLower = word.toLowerCase();
  // Text in all caps ("HUBSPOT IS HERE") keeps the name's letters.
  if (lower === wordLower) return ALL_CAPS.test(bare) ? "exact" : "case";
  if (lower === `${wordLower}s` || lower === `${wordLower}es`) return "variant";
  return wordLower.length >= 5 &&
    lower.slice(0, 3) === wordLower.slice(0, 3) &&
    editDistanceAtMostOne(lower, wordLower)
    ? "variant"
    : null;
}

/** Whether a case-only difference is a misspelling rather than ordinary prose. */
function wrongCase(token: string, word: string, multiWord: boolean): boolean {
  if (/\p{Lu}/u.test(word.slice(1))) return true;
  // "Brail market": one word of a multi-word name lost its capital.
  return multiWord && /^\p{Lu}/u.test(word) && /^\p{Ll}/u.test(token);
}

/**
 * The brand's own name written another way: the wrong capitals ("Nmkr" for
 * NMKR, "Brail market"), or a multi-word name with one word slipped
 * ("Brail Markets" for Brail Market) while the others are exact. A single
 * word only counts with the wrong capitals: "Notions", "Canvas" and
 * "Strike" are words of their own. A lowercase copy of a multi-word name
 * ("the good company we keep") is prose. Links, handles and domains are
 * left alone.
 */
export function brandNameProblem(
  text: string,
  brandName: string | null | undefined,
): string | null {
  const name = brandName?.trim() ?? "";
  const words = [...name.matchAll(NAME_TOKEN)].map((match) => match[0]);
  if (words.length === 0 || words.join("").length < 3) return null;
  const tokens = [...text.matchAll(NAME_TOKEN)].filter((match) => {
    const start = match.index ?? 0;
    const before = text.slice(0, start);
    const after = text.slice(start + match[0].length);
    return !LINK_EDGE_BEFORE.test(before) && !LINK_EDGE_AFTER.test(after);
  });
  const multiWord = words.length > 1;
  for (let start = 0; start + words.length <= tokens.length; start++) {
    const window = tokens.slice(start, start + words.length);
    const gaps = window
      .slice(1)
      .map((token, index) =>
        text.slice(
          (window[index]!.index ?? 0) + window[index]![0].length,
          token.index ?? 0,
        ),
      );
    if (gaps.some((gap) => !/^[ \t]+$/.test(gap))) continue;
    const matches = window.map((token, index) =>
      matchNameWord(token[0], words[index]!),
    );
    if (matches.some((match) => match === null)) continue;
    if (matches.every((match) => match === "exact")) continue;
    const variants = matches.filter((match) => match === "variant").length;
    if (variants > 0) {
      if (!multiWord || variants > 1) continue;
      if (matches.some((match) => match === "case")) continue;
    }
    if (multiWord) {
      const atSentenceStart = SENTENCE_START.test(
        text.slice(0, window[0]!.index ?? 0),
      );
      const capitalised = window.some(
        (token, index) =>
          /^\p{Lu}/u.test(token[0]) && !(index === 0 && atSentenceStart),
      );
      if (!capitalised) continue;
    }
    const wrong =
      variants > 0 ||
      matches.some(
        (match, index) =>
          match === "case" &&
          wrongCase(
            window[index]![0].replace(/['’]s$/iu, ""),
            words[index]!,
            multiWord,
          ),
      );
    if (!wrong) continue;
    const written = text.slice(
      window[0]!.index ?? 0,
      (window.at(-1)!.index ?? 0) + window.at(-1)![0].length,
    );
    return `writes the brand's name as "${written}"; write it "${name}", exactly as the brand does`;
  }
  return null;
}

/**
 * Mistakes that make a bot-written post look broken or reach fewer people,
 * as one message for the bot to fix and retry; null when the post is fine.
 */
export function socialPostFormattingError(
  provider: SocialPostProvider,
  post: {
    texts: readonly (string | null | undefined)[];
    /** The main post's own text, where a link costs reach. */
    body: string;
    firstComment: string | null;
    /** The owner asked for the link in the post itself. */
    linkInPost?: boolean;
    /** Planned post format when known (e.g. `short`, `talking_video`, `video`). */
    format?: string | null;
  },
): string | null {
  const problems: string[] = [];
  const markdown = MARKDOWN.filter(({ pattern }) =>
    post.texts.some((text) => text && pattern.test(text)),
  ).map(({ label }) => label);
  if (markdown.length > 0)
    problems.push(
      `it uses Markdown (${markdown.join(", ")}), which ${provider} shows as raw symbols; write plain text`,
    );
  const copy = [
    ...new Set(post.texts.flatMap((text) => bannedCopyProblems(text ?? ""))),
  ];
  if (copy.length > 0) problems.push(`it ${copy.join("; it ")}`);
  if (post.texts.some((text) => text && FAKE_STYLED_LETTERS.test(text)))
    problems.push(
      "it uses fake bold or italic letters, which screen readers spell out and search cannot find; write plain letters",
    );
  if (provider === "youtube" && isYoutubeShortFormat(post.format, post.body)) {
    const titleProblem = youtubeTitleProblem(post.body);
    if (titleProblem) problems.push(titleProblem);
  }
  const wall = PARAGRAPH_NETWORKS.has(provider) ? wallOfText(post.body) : null;
  if (wall)
    problems.push(
      `the paragraph starting "${wall}" is a wall of text on a phone; split it into paragraphs of one or two sentences with a blank line between them`,
    );
  const hashtags = Math.max(
    0,
    ...post.texts.map((text) => text?.match(HASHTAG)?.length ?? 0),
  );
  if (hashtags > MAX_HASHTAGS[provider])
    problems.push(
      `it has ${hashtags} hashtags; use at most ${MAX_HASHTAGS[provider]} on ${provider}`,
    );
  const linkProblem =
    !post.linkInPost &&
    URL.test(post.body) &&
    (UNCLICKABLE_LINKS.has(provider) || LINK_PENALTY.has(provider));
  if (linkProblem) {
    if (UNCLICKABLE_LINKS.has(provider))
      problems.push(
        `links are not clickable in ${provider} captions; point to the link in bio instead`,
      );
    else
      problems.push(
        `the link in the post body makes ${provider} show it to fewer people; move it to firstComment`,
      );
  }
  if (provider === "x" && X_FIRST_COMMENT_PHRASE.test(post.body)) {
    problems.push(
      'it says "first comment" on X; use "in the reply" or "reply below" on X instead',
    );
  }
  const pointsToComment =
    POINTS_TO_EXPLICIT_COMMENT_LINK.test(post.body) ||
    (POINTS_TO_LINK_BELOW.test(post.body) &&
      !(post.linkInPost && URL.test(post.body)));
  if (
    LINK_PENALTY.has(provider) &&
    pointsToComment &&
    !URL.test(post.firstComment ?? "")
  )
    problems.push(
      provider === "x"
        ? "it points to a link in the reply, but firstComment holds no link; either put the link in firstComment or drop the reply pointer"
        : "it says the link is in the first comment, but firstComment holds no link; put the link in firstComment",
    );
  if (problems.length === 0) return null;
  return `Rewrite the post: ${problems.join("; ")}.${
    linkProblem
      ? " A link the owner gave you still goes in firstComment; pass linkInPost true only when they said in words to put it in the post itself."
      : ""
  }`;
}

const LINK = /https?:\/\/[^\s<>"]+/g;
const TRAILING_PUNCTUATION = /[.,!?;:'"]$/;

/** How much of a matched link is prose punctuation after it: a stop, a quote, or a ")" it never opened. */
function trailingLength(raw: string): number {
  let end = raw.length;
  for (;;) {
    const last = raw[end - 1] ?? "";
    const link = raw.slice(0, end);
    const unopened =
      last === ")" &&
      (link.match(/\)/g) ?? []).length > (link.match(/\(/g) ?? []).length;
    if (!TRAILING_PUNCTUATION.test(last) && !unopened) break;
    end -= 1;
  }
  return raw.length - end;
}

/**
 * Adds UTM tags to the links in a text that point at the business's own
 * site, so its analytics shows those visits by network instead of as
 * direct. A link that already carries UTM tags, or goes elsewhere, stays.
 */
export function tagOwnLinks(
  text: string,
  input: {
    siteUrl: string;
    source: string;
    campaign: string;
    postId: string;
    placement?: string;
    offers?: readonly string[];
  },
): string {
  let site: string;
  try {
    site = new globalThis.URL(input.siteUrl).hostname.replace(/^www\./, "");
  } catch {
    return text;
  }
  let ordinal = 0;
  return text.replace(LINK, (raw) => {
    const link = raw.slice(0, raw.length - trailingLength(raw));
    const trailing = raw.slice(link.length);
    let url: URL;
    try {
      url = new globalThis.URL(link);
    } catch {
      return raw;
    }
    const host = url.hostname.replace(/^www\./, "");
    if (
      host !== site &&
      !host.endsWith(`.${site}`) &&
      !input.offers?.some((offer) => {
        const destination = globalThis.URL.parse(offer);
        return (
          destination?.origin === url.origin &&
          destination.pathname === url.pathname
        );
      })
    )
      return raw;
    const params = url.searchParams;
    const managed =
      params.get("utm_campaign")?.startsWith("cmo-") &&
      params.get("utm_medium") === "social";
    if (managed || !params.get("utm_source"))
      params.set("utm_source", input.source);
    if (!params.get("utm_medium")) params.set("utm_medium", "social");
    if (!params.get("utm_campaign")) params.set("utm_campaign", input.campaign);
    params.set(
      "utm_content",
      `post_${input.postId}_${input.placement ?? "body"}_${++ordinal}`,
    );
    return url.toString() + trailing;
  });
}

/** The text without the UTM tags scheduling adds to its links. */
export function withoutLinkTags(text: string): string {
  return text.replace(LINK, (raw) => {
    const link = raw.slice(0, raw.length - trailingLength(raw));
    const url = globalThis.URL.parse(link);
    if (!url) return raw;
    for (const name of [...url.searchParams.keys()])
      if (name.startsWith("utm_")) url.searchParams.delete(name);
    return url.toString() + raw.slice(link.length);
  });
}

export interface TrackedLink {
  url: string;
  utmContent: string;
  placement: string;
}

export function trackedPostLinks(
  post: {
    id: string;
    provider?: string;
    createdAt?: Date;
    text: string;
    firstComment?: string | null;
    threadParts?: readonly { text: string }[];
  },
  website?: string | null,
): TrackedLink[] {
  const links: TrackedLink[] = [];
  function read(text: string, placement: string) {
    let ordinal = 0;
    for (const [raw] of text.matchAll(LINK)) {
      const url = raw.slice(0, raw.length - trailingLength(raw));
      const utmContent =
        globalThis.URL.parse(url)?.searchParams.get("utm_content");
      if (utmContent === `post_${post.id}_${placement}_${ordinal + 1}`) {
        links.push({ url, utmContent, placement });
        ordinal++;
      }
    }
  }
  read(post.text, "body");
  if (post.firstComment) read(post.firstComment, "comment");
  post.threadParts?.forEach((part, i) => read(part.text, `thread${i + 1}`));
  if (
    website &&
    post.createdAt &&
    (post.provider === "instagram" || post.provider === "tiktok") &&
    /\blink in (?:my |our |the )?bio\b/i.test(post.text)
  ) {
    read(
      postLinkTagger(
        website,
        post.id,
        post.provider,
        post.createdAt,
      )(website, "bio"),
      "bio",
    );
  }
  return links;
}

export function postLinkTagger(
  siteUrl: string | null | undefined,
  postId: string,
  source: string,
  date: Date,
  offers?: readonly string[],
) {
  const campaign = `cmo-${date.toISOString().slice(0, 7)}`;
  return (text: string, placement = "body") =>
    siteUrl
      ? tagOwnLinks(text, {
          siteUrl,
          postId,
          source,
          campaign,
          placement,
          offers,
        })
      : text;
}
