/**
 * Marketing words a CMO owner, a founder who is not a marketer, would have
 * to look up, each with what to say instead. Cuso's rules quote this list
 * and Core's strategy review refuses these words in what the owner reads
 * (owner, 2026-11-22: "crystal clear and understandable for non-marketing
 * people. EASY.").
 */
export const CMO_PLAIN_WORDS: readonly {
  /** How the word is written; matched as a whole word, any case. */
  term: string;
  /** What to say instead, as an instruction. */
  plain: string;
  /** The word as a pattern when it needs more than the plain term. */
  pattern?: RegExp;
}[] = [
  { term: "impressions", plain: "how many people saw it" },
  {
    term: "engagement",
    plain: "likes, replies and shares",
    pattern: /\bengagements?( rate)?\b/i,
  },
  {
    term: "CTR",
    plain: "how many who saw it clicked",
    pattern: /\b(CTR|click-?through( rate)?)\b/i,
  },
  {
    term: "conversion",
    plain: "the sign-up, sale or booking itself",
    pattern: /\bconver(sions?|t(s|ed|ing)?)\b/i,
  },
  {
    term: "leads",
    plain: "the people by name (founders who…) or the sign-ups",
    // Only the marketing noun: "qualified leads", "for leads", a sentence
    // that starts "Leads …". A job title ("project leads") stays.
    pattern:
      /(^|[.!?:;]\s+|\b(qualified|new|more|warm|cold|inbound|sales|marketing|the|our|your|these|those|of|from|get|generate|capture|nurture|convert|for|turn|bring|with)\s+)leads\b/i,
  },
  { term: "qualified", plain: "who they are (leave the word out)" },
  {
    term: "funnel",
    plain: "the steps from first hearing of you to buying",
  },
  { term: "cadence", plain: "how often" },
  { term: "ICP", plain: "your best buyer" },
  { term: "SERP", plain: "Google's results" },
  { term: "KPI", plain: "the number we watch", pattern: /\bKPIs?\b/ },
  {
    term: "touchpoint",
    plain: "where they see you",
    pattern: /\btouchpoints?\b/i,
  },
  {
    term: "top of funnel",
    plain: "people who don't know you yet",
    pattern:
      /\b(top|middle|bottom)[- ]of[- ](the[- ])?funnel\b|\b(TOFU|MOFU|BOFU)\b/i,
  },
  {
    term: "nurture",
    plain: "keep in touch with",
    pattern: /\bnurtur(e|es|ed|ing)\b/i,
  },
  { term: "activation", plain: "the first time they really use it" },
  { term: "attribution", plain: "where each sign-up came from" },
  {
    term: "retargeting",
    plain: "ads to people who visited before",
    pattern: /\bre-?target(ing|ed)?\b/i,
  },
  { term: "UGC", plain: "posts made by customers" },
  { term: "CTA", plain: "the one thing to do next", pattern: /\bCTAs?\b/ },
  { term: "thought leadership", plain: "what you know that others don't" },
  { term: "value proposition", plain: "why people buy it" },
  { term: "awareness", plain: "people finding out about you" },
  { term: "omnichannel", plain: "every network" },
  { term: "average position", plain: "place on Google" },
  {
    term: "crawl",
    plain: "Google reading your site",
    pattern: /\bcrawl(?:s|ed|ers?|ing)?\b/i,
  },
  {
    term: "redirect",
    plain: "an old address that forwards to a new one",
    pattern: /\bredirect(?:s|ed|ing)?\b/i,
  },
  {
    term: "internal link",
    plain: "a link between your own pages",
    pattern: /\binternal links?\b/i,
  },
  { term: "structured data", plain: "hidden labels for Google" },
  { term: "JSON-LD", plain: "hidden labels for Google" },
  { term: "schema markup", plain: "hidden labels for Google" },
  {
    term: "indexed",
    plain: "in Google's list",
    pattern: /\b(?:indexed|indexing|de-?indexed)\b/i,
  },
  { term: "canonical", plain: "the main address of a page" },
  {
    term: "backlinks",
    plain: "links from other sites",
    pattern: /\bbacklinks?\b/i,
  },
];

/** The words from `CMO_PLAIN_WORDS` in `text`, each once, in list order. */
export function cmoJargonIn(text: string): { term: string; plain: string }[] {
  return CMO_PLAIN_WORDS.filter(({ term, pattern }) =>
    (
      pattern ??
      new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i")
    ).test(text),
  ).map(({ term, plain }) => ({ term, plain }));
}

/** The list as one line for Cuso's rules: `"impressions" → how many people saw it; …`. */
export function cmoPlainWordsLine(): string {
  return CMO_PLAIN_WORDS.map(({ term, plain }) => `"${term}" → ${plain}`).join(
    "; ",
  );
}

export const CMO_STANDARD_PILLARS = [
  "Education",
  "Product",
  "Social Proof",
  "Behind the Scenes",
  "Inspiration",
  "Entertainment",
  "Community",
  "Promotional",
] as const;

const STANDARD_PILLAR_CANONICAL = new Map<string, string>(
  CMO_STANDARD_PILLARS.map((name) => [name.toLowerCase(), name]),
);

/** True when `contentLanguage` is unset or specifies English (`"English"`, `"en"`, `"en-US"`). */
export function isEnglishCmoContentLanguage(
  contentLanguage?: string | null,
): boolean {
  const trimmed = contentLanguage?.trim();
  if (!trimmed) return true;
  return /^(?:en(?:glish)?)(?:[-_\s]|$)/i.test(trimmed);
}

/**
 * Checks that every pillar name in an English-language strategy matches one of
 * the 8 plain standard pillars without duplicates. Returns concrete fix notes.
 */
export function cmoNonStandardPillarProblems(
  pillars: readonly { name: string }[],
  contentLanguage?: string | null,
): string[] {
  if (pillars.length === 0 || !isEnglishCmoContentLanguage(contentLanguage)) {
    return [];
  }
  const problems: string[] = [];
  const seen = new Set<string>();
  const nonStandard: string[] = [];
  const duplicates: string[] = [];
  for (const pillar of pillars) {
    const normalized = pillar.name.trim().replace(/\s+/g, " ").toLowerCase();
    if (!normalized) continue;
    const canonical = STANDARD_PILLAR_CANONICAL.get(normalized);
    if (!canonical) {
      nonStandard.push(pillar.name.trim());
      continue;
    }
    if (seen.has(canonical)) {
      duplicates.push(pillar.name.trim());
    } else {
      seen.add(canonical);
    }
  }
  if (nonStandard.length > 0) {
    problems.push(
      `these pillars use invented custom titles (${nonStandard.map((n) => `"${n}"`).join(", ")}) instead of the plain standard pillar names: rename every pillar strictly to one of ${CMO_STANDARD_PILLARS.join(", ")}, put the brand-specific buyer angle in each pillar's why (<= 12 plain words), and move affected calendar entries to the matching standard pillar name.`,
    );
  }
  if (duplicates.length > 0) {
    problems.push(
      `duplicate standard pillars (${duplicates.map((n) => `"${n}"`).join(", ")}); keep each pillar on a distinct standard name from ${CMO_STANDARD_PILLARS.join(", ")}.`,
    );
  }
  return problems;
}

const RESEARCH_ID_RE = /\bi\d{1,4}\b/g;
const INTERNAL_SLOT_ID_RE =
  /\b(?:m-[a-z]+-\d{8}-\d+|(?:yt|tt|ig|fb|li|x)\d{4}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\d{2}-[a-z]{2,4}-[a-z0-9]+|w\d+-\d{1,3})\b/gi;

/** Extracts internal industry research ids (e.g. `["i4", "i112"]`) from text, deduped. */
export function extractCmoResearchIds(
  text: string | null | undefined,
): string[] {
  if (!text) return [];
  const seen = new Set<string>();
  for (const match of text.matchAll(RESEARCH_ID_RE)) {
    seen.add(match[0]);
  }
  return [...seen];
}

function capitalizeSentenceStart(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  return trimmed.replace(/^([a-z])/, (_, ch: string) => ch.toUpperCase());
}

/**
 * Strips internal industry research ids (`i18`, `i112`) and internal calendar
 * slot ids (`tt1209`, `dec09-ig-r1`, `m-x-20261209-1`) from founder-facing
 * brief text so the Calendar UI reads as clean plain English.
 */
export function stripCmoInternalIds(text: string): string {
  if (!text) return "";
  let out = text;

  // Lead-in cross-post slot boilerplate: "Shared Dec 9 clip 1 with tt1209 and dec09-ig-r1: use only..."
  out = out.replace(
    /^\s*Shared\s+[^:]{0,80}\b(?:yt|tt|ig|fb|li|x)\d{4}\b[^:]{0,80}:\s*/i,
    "",
  );
  // "Reuse the cleared vertical footage from yt1209 unchanged..."
  out = out.replace(
    /\s+(?:from|with)\s+(?:(?:m-[a-z]+-\d{8}-\d+|(?:yt|tt|ig|fb|li|x)\d{4}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\d{2}-[a-z]{2,4}-[a-z0-9]+)\s*(?:,?\s*(?:and|&)\s*)?)+/gi,
    " ",
  );
  // "Reuse yt1209 unchanged:" -> "Reuse the shared clip unchanged:"
  out = out.replace(
    /\b(Reuse)\s+(?:m-[a-z]+-\d{8}-\d+|(?:yt|tt|ig|fb|li|x)\d{4}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\d{2}-[a-z]{2,4}-[a-z0-9]+)\b/gi,
    "$1 the shared clip",
  );

  // Possessive research refs: "Use i12's 8.18%..." / "Cite i71's 547..." -> "Use the 8.18%..."
  out = out.replace(/\bi\d{1,4}['’]s\b/g, "the");

  // Lead-in imperatives anchored on an id:
  // "Use i30 to animate..." -> "Animate..."
  out = out.replace(/^\s*Use\s+\bi\d{1,4}\b\s+to\s+/i, "");
  // "Use i95 for a split image..." / "Use i11 in a chain..." -> "A split image..."
  out = out.replace(/^\s*Use\s+\bi\d{1,4}\b\s+(?:for|in|as)\s+/i, "");
  // "Build on i62 with a checklist..." -> "A checklist..."
  out = out.replace(/^\s*Build\s+on\s+\bi\d{1,4}\b\s+(?:with|to|for)\s+/i, "");
  // "Turn i21 into a handoff question..." -> "A handoff question..."
  out = out.replace(/^\s*Turn\s+\bi\d{1,4}\b\s+into\s+/i, "");

  // Mid-sentence clauses:
  // "explain how i112 found..." -> "explain how recent research found..."
  out = out.replace(
    /\b(explain\s+how|show\s+how|note\s+that|highlight\s+how)\s+\bi\d{1,4}\b\b/gi,
    "$1 recent research",
  );
  // Parenthetical/bracketed research id lists: "(i3, i7, i11)", "(i3, i7 and i11)",
  // "(i3 & i7)", "(sources: i3, i7, i11)", "[i3, i7]"
  out = out.replace(
    /\s*[([](?:\s*(?:[Ss]ources?|[Rr]efs?|[Ii]tems?|[Rr]esearch|[Ss]ee)\s*[:;]?\s*)?\bi\d{1,4}\b(?:(?:,\s*(?:(?:and|AND|&)\s+)?|\s*[;/]\s*|\s+(?:and|AND|&)\s+)\bi\d{1,4}\b)*\s*[\])]/g,
    "",
  );
  // Trailing/inline prepositional refs: "from i23:", "with i17:", "per i16", "citing i3, i7 and i11"
  out = out.replace(
    /\s+\b(?:[Ff]rom|[Ww]ith|[Pp]er|[Vv]ia|[Cc]iting|[Uu]sing|[Oo]n)\s+\bi\d{1,4}\b(?:(?:,\s*(?:(?:and|AND|&)\s+)?|\s+(?:and|AND|&)\s+)\bi\d{1,4}\b)*(?=\s*[:;.,!?]|\s|$)/g,
    "",
  );
  // Bare semicolon/comma/colon citation tails: "; i2.", ": i2, i3.", ", i2."
  out = out.replace(
    /\s*[;:,]\s*\bi\d{1,4}\b(?:(?:\s*,\s*|\s+(?:and|AND|&)\s+)\bi\d{1,4}\b)*(?=\s*[.;!?]|\s*$)/g,
    "",
  );
  // Remaining standalone research ids or internal slot ids
  out = out.replace(RESEARCH_ID_RE, "recent research");
  out = out.replace(INTERNAL_SLOT_ID_RE, "");

  // Clean up duplicate "the the", stray spaces before punctuation, double spaces
  out = out
    .replace(/\bthe\s+the\b/gi, "the")
    .replace(/\s+([,:;.!?])/g, "$1")
    .replace(/,\s*([.!?])/g, "$1")
    .replace(/\(\s*\)/g, "")
    .replace(/\[\s*\]/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();

  return capitalizeSentenceStart(out);
}
