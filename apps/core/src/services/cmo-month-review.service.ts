import { Prisma } from "@sokosumi/database";
import {
  type BrandBrain,
  CMO_SOKO_BOT_VERSION_ID,
  type CmoCalendarEntry,
  type CmoPillar,
  cmoRevisedWritingSkills,
  getSokoBotVersion,
  judgedWritingRules,
  type MarketingStrategyPlan,
  WRITING_SKILLS,
  writingSkillsBrief,
} from "@sokosumi/soko-bot";
import { z } from "zod";
import { notifyCusoLowCreditsAfterCharge } from "@/helpers/cuso-low-credit-notification";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { createCoreLogger } from "@/lib/evlog";
import {
  bannedCopyProblems,
  youtubeTitleProblem,
} from "@/lib/social-post-writing";
import {
  evaluateWithJev,
  type JevAnswer,
  type JevQuestion,
} from "@/lib/soko-bot/jev";
import {
  type CmoIndustryResearch,
  readCmoIndustry,
} from "@/services/cmo-industry.service";
import {
  CMO_SHARE_TOLERANCE,
  samePillar,
} from "@/services/cmo-plan-review.service";
import type { CmoSitePage } from "@/services/cmo-site-index";
import { readCmoSitePages } from "@/services/cmo-site-pages.service";
import { isMarketingFilePiece } from "@/services/marketing-strategy.service";
import { readMarketingPieceText } from "@/services/marketing-strategy-files.service";
import { otherClaimArgued } from "@/services/social-posts.service";
import { recordSokoBotCheckUsage } from "@/services/soko-bot-billing.service";

/**
 * Once the month is made, Jev, a separate evaluation model, reads every
 * piece: which pillar it is really about, whether it follows its network's
 * writing skill, and whether it sounds like the brand. A calendar can hold
 * the pillars while the words drift to one favourite topic, and a month of
 * forty pieces drifts from the skills and the voice. Pieces still to come
 * that miss get one rewrite run; after it, Jev reads the month again for the
 * owner and nothing more is rewritten.
 */

/** What Jev read the month as; stored on the approved version. */
export const cmoMonthReviewSchema = z.object({
  /** 1 after the made month, 2 after the rewrite run. */
  round: z.number().int().min(1).max(2),
  checkedAt: z.string(),
  /** Entry id → the pillar its words are about, or null for none of them. */
  pieces: z.record(z.string(), z.string().nullable()),
  /**
   * Entry id → whether Jev read its words as following its writing skill and
   * the brand voice, and what Core's own count found wrong.
   */
  writing: z
    .record(
      z.string(),
      z.object({
        followsSkill: z.boolean(),
        soundsLikeBrand: z.boolean(),
        /** The skill's rules Jev read it as missing. */
        missed: z.array(z.string()).default([]),
        problems: z.array(z.string()).default([]),
      }),
    )
    .default({}),
  /** The rewrite run this review started, by its client turn id. */
  rewriteRunId: z.string().optional(),
  /** How many of the month's styled pictures took each kind of print. */
  pictureKinds: z.record(z.string(), z.number()).optional(),
});
export type CmoMonthReview = z.infer<typeof cmoMonthReviewSchema>;

export function parseCmoMonthReview(value: unknown): CmoMonthReview | null {
  const parsed = cmoMonthReviewSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export interface CmoPillarShare {
  name: string;
  /** The plan's share, in percent. */
  planned: number;
  /** The share of the checked pieces Jev read as this pillar, in percent. */
  made: number;
  pieces: number;
}

/** Each pillar's planned share beside the share its pieces really have. */
export function cmoPillarShares(
  pillars: readonly CmoPillar[],
  review: Pick<CmoMonthReview, "pieces">,
): CmoPillarShare[] {
  const read = Object.values(review.pieces);
  return pillars.map((pillar) => {
    const pieces = read.filter(
      (name) => name !== null && samePillar(name, pillar.name),
    ).length;
    return {
      name: pillar.name,
      planned: pillar.share,
      made: read.length ? Math.round((pieces / read.length) * 100) : 0,
      pieces,
    };
  });
}

/** Whether a pillar's made share strays from its plan by more than the mix may. */
export function cmoPillarsOff(shares: readonly CmoPillarShare[]): boolean {
  return shares.some(
    (share) => Math.abs(share.made - share.planned) > CMO_SHARE_TOLERANCE,
  );
}

export type CmoPieceToRewrite = CmoCalendarEntry & {
  reasons: string[];
  /** Its words read as another pillar than its entry names. */
  offPillar: boolean;
};

/**
 * Pieces still to come that the rewrite run fixes, each with why: words that
 * read as another pillar (only when the month's shares are off), words that
 * miss their network's skill, or words that do not sound like the brand. A
 * published piece stays as it is, and so does a pillar Jev cannot rewrite
 * towards: an older plan's entries sometimes named none of its pillars.
 */
export function cmoPiecesToRewrite(
  strategy: Pick<MarketingStrategyPlan, "pillars" | "calendar">,
  review: CmoMonthReview,
  now: Date,
): CmoPieceToRewrite[] {
  const today = now.toISOString().slice(0, 10);
  const pillarsOff = cmoPillarsOff(cmoPillarShares(strategy.pillars, review));
  return strategy.calendar.flatMap((entry) => {
    if (entry.status === "published" || entry.date < today) return [];
    const reasons: string[] = [];
    let offPillar = false;
    const planned = strategy.pillars.find(
      (pillar) => entry.pillar && samePillar(entry.pillar, pillar.name),
    );
    if (pillarsOff && planned && entry.id in review.pieces) {
      const readAs = review.pieces[entry.id] ?? null;
      offPillar = !readAs || !samePillar(readAs, planned.name);
      if (offPillar)
        reasons.push(
          `pillar ${planned.name}, but reads as ${readAs ?? "none of the pillars"}`,
        );
    }
    const writing = review.writing[entry.id];
    if (writing && !writing.followsSkill)
      reasons.push(
        ...(writing.missed.length > 0
          ? writing.missed.map((rule) => `misses "${rule}"`)
          : ["misses its network's writing skill"]),
      );
    if (writing) reasons.push(...writing.problems);
    if (writing && !writing.soundsLikeBrand)
      reasons.push("does not sound like the brand");
    return reasons.length > 0 ? [{ ...entry, reasons, offPillar }] : [];
  });
}

/** Jev reads a piece's opening; enough to tell its topic and its shape. */
const READ_CHARS = 1_500;
/** A piece asks one question per rule, so a batch holds only a few pieces. */
const PIECES_PER_CHECK = 3;
/** Below this Jev is not confident a piece holds the bar; raised from 0.35 so mediocre slop gets rewritten. */
export const CMO_MONTH_REVIEW_PASS_PROBABILITY = 0.55;
/** Bound concurrent Jev batches so big months never burst 100+ calls at once. */
export const CMO_MONTH_REVIEW_MAX_CONCURRENCY = 12;
const JEV_BATCH_TRIES = 2;
const JEV_RETRY_DELAY_MS = 50;

/** Crisp human-and-non-slop gate asked on every piece. */
export const CMO_HUMAN_NON_SLOP_RULE =
  "It reads like a real founder or marketer of this business wrote it without wincing: natural first-person voice, no generic textbook advice, no third-person self-citation ('Brand's page states...'), no leaked prompt labels ('Hook:', 'Slide 1:') and no unprompted compliance disclaimers.";

/** Revised writing skills Jev and rewrite runs hold pieces to (includes CMO's specific LinkedIn skill). */
const CMO_REVIEW_WRITING_SKILLS = cmoRevisedWritingSkills(
  getSokoBotVersion(CMO_SOKO_BOT_VERSION_ID).skills,
  WRITING_SKILLS,
);

function rulesForPiece(
  piece: Pick<CmoMadePiece, "channel" | "format">,
): string[] {
  return [
    ...judgedWritingRules(
      piece.channel,
      piece.format,
      CMO_REVIEW_WRITING_SKILLS,
    ),
    CMO_HUMAN_NON_SLOP_RULE,
  ];
}

export interface CmoMadePiece {
  id: string;
  channel: string;
  format: string;
  title: string;
  /** Its opening, for Jev. */
  text: string;
  /** Spoken/on-screen video script when the entry is a video. */
  script?: string;
  /** On-screen opening hook line for short videos. */
  hookLine?: string;
  /** Carousel slide lines/headlines when present. */
  slides?: string[];
  /** First comment attached to the Social post, when present. */
  firstComment?: string;
  /** Cross-posted videoOf copy: graded for skill/voice/counted rules, skipped from pillar shares. */
  skipPillar?: boolean;
  /** What Core's count found wrong in the whole text. */
  problems: string[];
}

function field(text: string, name: string): string | null {
  return fields(text, name)[0] ?? null;
}

/** Every value of a labelled line, such as each card's Headline. */
function fields(text: string, name: string): string[] {
  return [...text.matchAll(new RegExp(`^${name}:[ \\t]*(.+)$`, "gim"))].map(
    (match) => (match[1] ?? "").trim(),
  );
}

/** Meta shows this much of the primary text before "more". */
const META_VISIBLE_CHARS = 125;

function lengthProblem(
  name: string,
  value: string | null,
  [min, max]: readonly [number, number],
  aim: string,
): string | null {
  if (value === null) return `it has no ${name} line`;
  if (value.length < min || value.length > max)
    return `its ${name} is ${value.length} characters; make it ${aim}`;
  return null;
}

/** A Meta ad's point fits before "more", and each headline in Meta's range. */
function metaAdProblems(text: string): (string | null)[] {
  const primary = field(text, "Primary text");
  const point = primary?.split(/(?<=[.!?])\s/)[0] ?? "";
  const headlines = fields(text, "Headline");
  return [
    primary === null
      ? "it has no Primary text line"
      : point.length > META_VISIBLE_CHARS
        ? `its primary text's first sentence is ${point.length} characters; make its point fit in ${META_VISIBLE_CHARS}`
        : null,
    headlines.length === 0 ? "it has no Headline line" : null,
    ...headlines.map((headline) =>
      headline.length > 40
        ? `its headline "${headline.slice(0, 30)}…" is ${headline.length} characters; make it at most 40`
        : null,
    ),
  ];
}

/**
 * The counted rules of a file piece's skill, checked in code because Jev
 * cannot count. Social posts are counted when they are saved, and a search
 * ad's parts when its searchAd is.
 */
export function cmoCountedProblems(
  channel: string,
  format: string,
  text: string,
): string[] {
  const problems =
    channel === "meta_ads"
      ? metaAdProblems(text)
      : channel === "google_ads" && format === "display_ad"
        ? [
            lengthProblem(
              "Short headline",
              field(text, "Short headline"),
              [5, 30],
              "at most 30",
            ),
            lengthProblem(
              "Long headline",
              field(text, "Long headline"),
              [10, 90],
              "at most 90",
            ),
            lengthProblem(
              "Description",
              field(text, "Description"),
              [10, 90],
              "at most 90",
            ),
          ]
        : channel === "seo" && format === "page_fix"
          ? [
              lengthProblem(
                "Title",
                field(text, "Title"),
                [10, 60],
                "at most 60",
              ),
              lengthProblem(
                "Description",
                field(text, "Description"),
                [100, 160],
                "120 to 155",
              ),
            ]
          : channel === "seo" && format === "article"
            ? [
                lengthProblem(
                  "Description",
                  field(text, "Description"),
                  [100, 160],
                  "120 to 155",
                ),
                /^# \S/m.test(text) ? null : "it has no # title",
                namesLinkingPages(text)
                  ? null
                  : "it has no Link from: line naming the pages that should link to it",
              ]
            : channel === "newsletter"
              ? [
                  lengthProblem(
                    "Subject",
                    field(text, "Subject"),
                    [15, 60],
                    "30 to 50",
                  ),
                  field(text, "Preview") ? null : "it has no Preview line",
                ]
              : channel === "youtube"
                ? [youtubeTitleProblem(text)]
                : [];
  return problems.filter((problem) => problem !== null);
}

function extraCopyProblems(parts: {
  script?: string;
  hookLine?: string;
  slides?: string[];
  firstComment?: string;
}): string[] {
  const problems: string[] = [];
  const check = (label: string, value: string | undefined) => {
    if (!value) return;
    for (const problem of bannedCopyProblems(value)) {
      problems.push(`${label} ${problem}`);
    }
  };
  check("its script", parts.script);
  check("its hookLine", parts.hookLine);
  check("its firstComment", parts.firstComment);
  for (const [index, slide] of (parts.slides ?? []).entries()) {
    check(`slide ${index + 1}`, slide);
  }
  return [...new Set(problems)];
}

/** The month's made pieces and their words: a post's text (including videoOf captions, scripts, slides, firstComment) or a file's. */
async function madePieces(
  version: { id: string },
  calendar: readonly CmoCalendarEntry[],
): Promise<CmoMadePiece[]> {
  const made = calendar.filter(
    (entry) =>
      entry.status !== "skipped" &&
      (isMarketingFilePiece(entry)
        ? Boolean(entry.fileId)
        : Boolean(entry.draft)),
  );
  const socialPostIds = made.flatMap((entry) =>
    !isMarketingFilePiece(entry) ? [entry.socialPostId ?? entry.id] : [],
  );
  const firstCommentById = new Map<string, string>();
  if (socialPostIds.length > 0) {
    const rows = await Promise.resolve()
      .then(() =>
        prisma.socialPost?.findMany?.({
          where: { id: { in: [...new Set(socialPostIds)] } },
          select: { id: true, firstComment: true },
        }),
      )
      .catch(() => null);
    for (const row of rows ?? []) {
      const comment = row.firstComment?.trim();
      if (comment) firstCommentById.set(row.id, comment);
    }
  }
  const pieces = await Promise.all(
    made.map(async (entry): Promise<CmoMadePiece | null> => {
      const text = isMarketingFilePiece(entry)
        ? await readMarketingPieceText(version, entry.id).catch(() => null)
        : (entry.draft ?? null);
      if (!text?.trim()) return null;
      const script = entry.script?.trim() || undefined;
      const hookLine = entry.hookLine?.trim() || undefined;
      const slides =
        entry.slides?.length || entry.slideHeadlines?.length
          ? [
              ...(entry.slides ?? []),
              ...(entry.slideHeadlines ?? []).filter(
                (line) => !(entry.slides ?? []).includes(line),
              ),
            ].filter((line) => line.trim().length > 0)
          : undefined;
      const firstComment = !isMarketingFilePiece(entry)
        ? firstCommentById.get(entry.socialPostId ?? entry.id)
        : undefined;
      return {
        id: entry.id,
        channel: entry.channel,
        format: entry.format,
        title: entry.title,
        text: text.slice(0, READ_CHARS),
        ...(script ? { script: script.slice(0, READ_CHARS) } : {}),
        ...(hookLine ? { hookLine } : {}),
        ...(slides?.length ? { slides } : {}),
        ...(firstComment ? { firstComment: firstComment.slice(0, 500) } : {}),
        ...(entry.videoOf ? { skipPillar: true } : {}),
        problems: [
          ...cmoCountedProblems(entry.channel, entry.format, text),
          ...extraCopyProblems({ script, hookLine, slides, firstComment }),
        ],
      };
    }),
  );
  return pieces.filter((piece) => piece !== null);
}

/**
 * cmo-v8: each made piece whose words argue another piece's claim rather
 * than its own gets that as a problem, so the rewrite run gives it its own
 * point. A month without claims costs nothing.
 */
async function claimProblems(
  made: CmoMadePiece[],
  calendar: readonly CmoCalendarEntry[],
): Promise<{ flagged: number; costUsd: number }> {
  const claimOf = new Map(
    calendar.flatMap((entry) =>
      entry.claim?.trim() && entry.status !== "skipped" && !entry.videoOf
        ? [[entry.id, entry.claim.trim()] as const]
        : [],
    ),
  );
  const claims = [...claimOf.values()];
  const claimed = made.filter(
    (piece) => !piece.skipPillar && claimOf.has(piece.id),
  );
  let flagged = 0;
  let costUsd = 0;
  // A few at a time: a month of 171 pieces would otherwise wait on each.
  for (let start = 0; start < claimed.length; start += CLAIM_BATCH) {
    const batch = claimed.slice(start, start + CLAIM_BATCH);
    const results = await Promise.all(
      batch.map((piece) =>
        otherClaimArgued(piece.text, claimOf.get(piece.id) ?? null, claims),
      ),
    );
    batch.forEach((piece, index) => {
      const argued = results[index];
      costUsd += argued?.costUsd ?? 0;
      if (!argued?.problem) return;
      flagged += 1;
      piece.problems = [
        ...piece.problems,
        argued.problem.replace(/^Rewrite the post: it /, ""),
      ];
    });
  }
  return { flagged, costUsd };
}

const CLAIM_BATCH = 10;

/** How many styled pictures of the month took each kind of print. */
export async function cmoPictureKindMix(
  calendar: readonly CmoCalendarEntry[],
): Promise<Record<string, number>> {
  const ids = calendar.flatMap((entry) =>
    entry.status !== "skipped" && entry.styleReferenceId
      ? [entry.styleReferenceId]
      : [],
  );
  if (ids.length === 0) return {};
  const rows = await prisma.referenceImage.findMany({
    where: { id: { in: [...new Set(ids)] } },
    select: { id: true, kind: true },
  });
  const kindOf = new Map(rows.map((row) => [row.id, row.kind]));
  const mix: Record<string, number> = {};
  for (const id of ids) {
    const kind = kindOf.get(id);
    if (kind) mix[kind] = (mix[kind] ?? 0) + 1;
  }
  return mix;
}

function passes(
  answers: ReadonlyMap<string, JevAnswer>,
  key: string,
): boolean | null {
  const answer = answers.get(key);
  return answer?.type === "boolean"
    ? answer.probability >= CMO_MONTH_REVIEW_PASS_PROBABILITY
    : null;
}

/**
 * Whether an article names the pages that should link to it: after a
 * "Link from:" label, on its line or as the block under it, up to the next
 * heading.
 */
function namesLinkingPages(text: string): boolean {
  const label = /^(?:#+ )?\**Link from\**:\**[ \t]*(.*)$/im.exec(text);
  if (!label) return false;
  const block = text.slice(label.index + label[0].length).split(/^#/m)[0];
  return /[\p{L}\p{N}/]/u.test(`${label[1]}\n${block}`);
}

const MAX_PROFILE_FACTS_PER_SECTION = 6;
const MAX_SITE_FACT_PAGES = 30;
const MAX_SITE_FACTS_PER_PAGE = 4;
const MAX_INDUSTRY_FACT_ITEMS = 30;

/**
 * What the pieces' facts are checked against: what the business sells, charges,
 * has proven, all populated Brand Brain profile facts, documented site pages,
 * sourced industry research, and the approved plan's offer.
 */
export type CmoBrandFacts = Pick<
  BrandBrain,
  "summary" | "products" | "offers"
> &
  Pick<
    NonNullable<BrandBrain["profile"]>,
    "proof" | "pricing" | "customers" | "reputation"
  > & {
    customerQuotes: string[];
    profileFacts?: Record<string, { answer: string; facts: string[] }>;
    sitePages?: { url: string; title: string; facts: string[] }[];
    industryResearch?: { id: string; point: string; sourceTitle: string }[];
    planOffer: MarketingStrategyPlan["offer"];
  };

function formatSitePagesForFacts(
  pages:
    | readonly Pick<CmoSitePage, "url" | "title" | "facts">[]
    | null
    | undefined,
): NonNullable<CmoBrandFacts["sitePages"]> | undefined {
  if (!pages?.length) return undefined;
  const items = pages
    .slice(0, MAX_SITE_FACT_PAGES)
    .map((page) => ({
      url: page.url,
      title: page.title,
      facts: page.facts.slice(0, MAX_SITE_FACTS_PER_PAGE),
    }))
    .filter((page) => page.title || page.facts.length > 0);
  return items.length > 0 ? items : undefined;
}

function formatIndustryForFacts(
  items:
    | readonly Pick<
        CmoIndustryResearch["items"][number],
        "id" | "point" | "sourceTitle"
      >[]
    | null
    | undefined,
): NonNullable<CmoBrandFacts["industryResearch"]> | undefined {
  if (!items?.length) return undefined;
  return items.slice(0, MAX_INDUSTRY_FACT_ITEMS).map((item) => ({
    id: item.id,
    point: item.point,
    sourceTitle: item.sourceTitle,
  }));
}

export function cmoBrandFacts(
  brain: BrandBrain,
  planOffer: MarketingStrategyPlan["offer"],
  extra?: {
    sitePages?: readonly Pick<CmoSitePage, "url" | "title" | "facts">[] | null;
    industry?:
      | readonly Pick<
          CmoIndustryResearch["items"][number],
          "id" | "point" | "sourceTitle"
        >[]
      | null;
  },
): CmoBrandFacts {
  const profileFacts: Record<string, { answer: string; facts: string[] }> = {};
  for (const [key, section] of Object.entries(brain.profile ?? {})) {
    if (!section) continue;
    const answer = section.answer?.trim() ?? "";
    const facts = (section.findings ?? [])
      .filter((finding) => finding.evidence !== "inference")
      .map((finding) => finding.point?.trim())
      .filter((point): point is string => Boolean(point))
      .slice(0, MAX_PROFILE_FACTS_PER_SECTION);
    if (answer || facts.length > 0) profileFacts[key] = { answer, facts };
  }
  const sitePages = formatSitePagesForFacts(extra?.sitePages);
  const industryResearch = formatIndustryForFacts(extra?.industry);
  return {
    summary: brain.summary,
    products: brain.products,
    offers: brain.offers,
    customerQuotes: (brain.voiceOfCustomer ?? []).map((quote) => quote.quote),
    proof: brain.profile?.proof,
    pricing: brain.profile?.pricing,
    customers: brain.profile?.customers,
    reputation: brain.profile?.reputation,
    ...(Object.keys(profileFacts).length > 0 ? { profileFacts } : {}),
    ...(sitePages ? { sitePages } : {}),
    ...(industryResearch ? { industryResearch } : {}),
    planOffer,
  };
}

/** Runs `tasks` with at most `limit` in flight at once. */
async function runBounded<T>(
  tasks: readonly (() => Promise<T>)[],
  limit: number,
): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const index = next++;
      results[index] = await tasks[index]!();
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, tasks.length) }, worker),
  );
  return results;
}

/**
 * Jev's reading of each piece, a few pieces per question set, bounded to at
 * most 12 batches in flight with one retry on failure: its pillar (skipped on
 * videoOf copies so shares stay accurate), whether it follows its skill and
 * human-non-slop bar, and whether it sounds like the brand.
 */
export async function readCmoMonth(input: {
  pillars: readonly CmoPillar[];
  voice: BrandBrain["voice"] | null;
  facts?: CmoBrandFacts | null;
  pieces: readonly CmoMadePiece[];
  maxConcurrency?: number;
  retryDelayMs?: number;
}): Promise<
  Pick<CmoMonthReview, "pieces" | "writing"> & {
    costUsd: number;
    failedBatches?: number;
  }
> {
  const { pillars, voice, facts } = input;
  const concurrency = Math.max(
    1,
    input.maxConcurrency ?? CMO_MONTH_REVIEW_MAX_CONCURRENCY,
  );
  const retryDelayMs = input.retryDelayMs ?? JEV_RETRY_DELAY_MS;
  const criteria = Object.fromEntries([
    ...pillars.map((pillar, index) => [
      `p${index}`,
      pillar.why ? `${pillar.name}: ${pillar.why}` : pillar.name,
    ]),
    ["none", "None of these topics"],
  ]);
  const batches: CmoMadePiece[][] = [];
  for (let index = 0; index < input.pieces.length; index += PIECES_PER_CHECK)
    batches.push(input.pieces.slice(index, index + PIECES_PER_CHECK));

  const runBatch = async (batch: CmoMadePiece[]) => {
    const pieceRules = batch.map((piece) => rulesForPiece(piece));
    const hasExtras = (piece: CmoMadePiece) =>
      Boolean(
        piece.script ||
          piece.hookLine ||
          piece.slides?.length ||
          piece.firstComment,
      );
    const questions = Object.fromEntries(
      batch.flatMap((piece, index): [string, JevQuestion][] => {
        const subject = hasExtras(piece)
          ? `piece ${index} (its text plus any script, hookLine, slides and firstComment)`
          : `the text of piece ${index}`;
        return [
          ...(pillars.length > 0 && !piece.skipPillar
            ? [
                [
                  `pillar${index}`,
                  {
                    type: "choice",
                    instructions: `Which pillar is piece ${index} mostly about, judged by its text rather than its title?`,
                    criteria,
                  },
                ] satisfies [string, JevQuestion],
              ]
            : []),
          // One question per rule: asked all at once, Jev's doubts add up and good pieces fail.
          ...pieceRules[index]!.map(
            (rule, ruleIndex): [string, JevQuestion] => [
              `rule${index}_${ruleIndex}`,
              {
                type: "boolean",
                instructions: `Does ${subject} follow this rule? ${rule}`,
              },
            ],
          ),
          ...(voice
            ? [
                [
                  `voice${index}`,
                  {
                    type: "boolean",
                    instructions: `Does ${subject} sound like the brand voice (its tone, its do rules and its examples) and break none of its don't rules?`,
                  },
                ] satisfies [string, JevQuestion],
              ]
            : []),
        ];
      }),
    );
    const state = {
      pillars: pillars.map((pillar) => pillar.name),
      ...(voice ? { brandVoice: voice } : {}),
      ...(facts ? { brandFacts: facts } : {}),
      pieces: batch.map((piece, index) => ({
        piece: index,
        network: piece.channel,
        format: piece.format,
        title: piece.title,
        text: piece.text,
        ...(piece.script ? { script: piece.script } : {}),
        ...(piece.hookLine ? { hookLine: piece.hookLine } : {}),
        ...(piece.slides?.length ? { slides: piece.slides } : {}),
        ...(piece.firstComment ? { firstComment: piece.firstComment } : {}),
      })),
    };
    for (let attempt = 1; attempt <= JEV_BATCH_TRIES; attempt++) {
      try {
        const { answers, costUsd } = await evaluateWithJev({
          state,
          questions,
          timeoutMs: 30_000,
        });
        const read = batch.flatMap(
          (piece, index): [string, string | null][] => {
            if (piece.skipPillar) return [];
            const answer = answers.get(`pillar${index}`);
            if (answer?.type !== "choice") return [];
            const pillar = pillars[Number(answer.choice.slice(1))];
            return [
              [
                piece.id,
                answer.choice === "none" ? null : (pillar?.name ?? null),
              ],
            ];
          },
        );
        const writing = batch.flatMap(
          (piece, index): [string, CmoMonthReview["writing"][string]][] => {
            const verdicts = pieceRules[index]!.map((rule, ruleIndex) => ({
              rule,
              pass: passes(answers, `rule${index}_${ruleIndex}`),
            }));
            if (verdicts.every((verdict) => verdict.pass === null)) {
              if (piece.problems.length === 0) return [];
              return [
                [
                  piece.id,
                  {
                    followsSkill: true,
                    missed: [],
                    soundsLikeBrand: true,
                    problems: piece.problems,
                  },
                ],
              ];
            }
            const missed = verdicts
              .filter((verdict) => verdict.pass === false)
              .map((verdict) => verdict.rule);
            return [
              [
                piece.id,
                {
                  followsSkill: missed.length === 0,
                  missed,
                  soundsLikeBrand: voice
                    ? (passes(answers, `voice${index}`) ?? true)
                    : true,
                  problems: piece.problems,
                },
              ],
            ];
          },
        );
        return { read, writing, costUsd, failed: false };
      } catch {
        if (attempt < JEV_BATCH_TRIES && retryDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
        }
      }
    }
    const writing: [string, CmoMonthReview["writing"][string]][] =
      batch.flatMap((piece) =>
        piece.problems.length > 0
          ? [
              [
                piece.id,
                {
                  followsSkill: true,
                  missed: [],
                  soundsLikeBrand: true,
                  problems: piece.problems,
                },
              ],
            ]
          : [],
      );
    return { read: [], writing, costUsd: 0, failed: true };
  };

  const results = await runBounded(
    batches.map((batch) => () => runBatch(batch)),
    concurrency,
  );
  const failedBatches = results.filter((result) => result.failed).length;
  return {
    pieces: Object.fromEntries(results.flatMap((result) => result.read)),
    writing: Object.fromEntries(results.flatMap((result) => result.writing)),
    costUsd: results.reduce((sum, result) => sum + result.costUsd, 0),
    ...(failedBatches > 0 ? { failedBatches } : {}),
  };
}

/** The rewrite run's brief: each piece with what to fix, and the skills to fix it by. */
export function cmoRewriteMessage(input: {
  businessName: string;
  shares: readonly CmoPillarShare[];
  pieces: readonly CmoPieceToRewrite[];
}): string {
  // The shares only matter to Cuso when a piece here is off its pillar.
  const off = input.pieces.some((piece) => piece.offPillar)
    ? input.shares.filter(
        (share) => Math.abs(share.made - share.planned) > CMO_SHARE_TOLERANCE,
      )
    : [];
  return [
    `Background run: rewrite pieces in ${input.businessName}'s month`,
    "An evaluator read every piece you made. The pieces below miss their pillar, their network's writing skill or the brand's voice. Rewrite each one's words to fix what its line says, following your production skill and the writing skills below. Change only what a piece's line names: keep its other sentences, its facts from the Brand Brain and the strategy's offer, and its labelled lines as they are.",
    ...(off.length > 0
      ? [
          "",
          "These pillars are off the strategy:",
          ...off.map(
            (share) =>
              `- ${share.name}: planned ${share.planned}%, made ${share.made}% (${share.pieces} pieces)`,
          ),
          "A piece off its pillar must be plainly about its pillar from the first line.",
        ]
      : []),
    "",
    "Keep each piece's id, date, time, approach and campaign; keep its picture unless it shows something the new words no longer say, and keep a scheduled post scheduled.",
    "A Social post (by its id): get_social_post for its revision, then update_social_posts with every post to fix in one call. Any other piece: save_strategy part pieces with that entry's id and its new draft.",
    "",
    `Pieces (${input.pieces.length}):`,
    ...input.pieces.map(
      (piece) =>
        `- ${piece.id} · ${piece.channel}/${piece.format} · "${piece.title}" · ${piece.reasons.join("; ")}`,
    ),
    "",
    writingSkillsBrief(
      input.pieces.map((piece) => piece.channel),
      CMO_REVIEW_WRITING_SKILLS,
    ),
    "",
    "Then end with DONE: and one sentence for the owner. A reply without DONE: is treated as a progress note and you will be asked to continue.",
  ].join("\n");
}

async function enrichFactsForVersion(
  versionId: string,
  facts: CmoBrandFacts | null | undefined,
  projectId?: string,
): Promise<CmoBrandFacts | null | undefined> {
  if (!facts || (facts.sitePages && facts.industryResearch)) return facts;
  const resolvedProjectId =
    projectId ??
    (await Promise.resolve()
      .then(() =>
        prisma.marketingStrategy?.findUnique?.({
          where: { id: versionId },
          select: { projectId: true },
        }),
      )
      .then((row) => row?.projectId)
      .catch(() => undefined));
  if (!resolvedProjectId) return facts;
  const [site, industry] = await Promise.all([
    facts.sitePages
      ? Promise.resolve(null)
      : readCmoSitePages(resolvedProjectId).catch(() => null),
    facts.industryResearch
      ? Promise.resolve(null)
      : readCmoIndustry(resolvedProjectId).catch(() => null),
  ]);
  const sitePages = facts.sitePages ?? formatSitePagesForFacts(site?.pages);
  const industryResearch =
    facts.industryResearch ?? formatIndustryForFacts(industry?.items);
  return {
    ...facts,
    ...(sitePages ? { sitePages } : {}),
    ...(industryResearch ? { industryResearch } : {}),
  };
}

/**
 * Reviews a made month once, and once more after its rewrite run.
 * `startRewrite` starts the run under the given id. Safe to call from any
 * sync: a review another caller already stored is left alone.
 */
export async function advanceCmoMonthReview(input: {
  sokoBotId: string;
  projectId?: string;
  businessName: string;
  version: { id: string; monthReview: unknown };
  strategy: Pick<MarketingStrategyPlan, "pillars" | "calendar">;
  voice: BrandBrain["voice"] | null;
  facts?: CmoBrandFacts | null;
  runs: readonly { clientTurnId: string; status: string }[];
  runIdPrefix: string;
  ready: number;
  now: Date;
  startRewrite: (message: string, clientTurnId: string) => Promise<unknown>;
}): Promise<void> {
  const { version, strategy, now } = input;
  const before = parseCmoMonthReview(version.monthReview);
  if (before && (before.round === 2 || !before.rewriteRunId)) return;
  if (before) {
    const run = input.runs.find(
      (candidate) => candidate.clientTurnId === before.rewriteRunId,
    );
    if (
      !run ||
      ["STARTING", "RUNNING", "CANCEL_REQUESTED"].includes(run.status)
    )
      return;
  }
  const round = before ? 2 : 1;
  const made = await madePieces(version, strategy.calendar);
  if (made.length === 0) return;
  const argued = await claimProblems(made, strategy.calendar);
  const pictureKinds = await cmoPictureKindMix(strategy.calendar);
  const facts = await enrichFactsForVersion(
    version.id,
    input.facts,
    input.projectId,
  );
  const read = await readCmoMonth({
    pillars: strategy.pillars,
    voice: input.voice,
    facts,
    pieces: made,
  });
  // Production runs in the cron or after a response, so its own event.
  createCoreLogger({
    operation: "cmo_month_review",
    marketingStrategy: { id: version.id },
    cmoMonthReview: {
      round,
      made: made.length,
      read: Object.keys(read.writing).length,
      offSkill: Object.values(read.writing).filter(
        (w) => !w.followsSkill || w.problems.length > 0,
      ).length,
      offVoice: Object.values(read.writing).filter((w) => !w.soundsLikeBrand)
        .length,
      arguesAnotherClaim: argued.flagged,
      ...(read.failedBatches ? { failedBatches: read.failedBatches } : {}),
      pictureKinds,
      costUsd: read.costUsd + argued.costUsd,
    },
  }).emit();
  const charge = await recordSokoBotCheckUsage({
    sokoBotId: input.sokoBotId,
    key: `cmo-review:${version.id}:${round}`,
    costUsd: read.costUsd + argued.costUsd,
  });
  // After the charge committed, like a turn's (SOKD-246).
  if (charge.chargedCents > 0n && charge.cusoProjectId) {
    await notifyCusoLowCreditsAfterCharge(
      charge.cusoProjectId,
      createNetworkScope("mainnet"),
    );
  }
  if (
    Object.keys(read.pieces).length === 0 &&
    Object.keys(read.writing).length === 0
  )
    return;
  const review: CmoMonthReview = {
    round,
    checkedAt: now.toISOString(),
    pieces: read.pieces,
    writing: read.writing,
    ...(before?.rewriteRunId ? { rewriteRunId: before.rewriteRunId } : {}),
    pictureKinds,
  };
  const rewrite = before ? [] : cmoPiecesToRewrite(strategy, review, now);
  const runId =
    rewrite.length > 0 ? `${input.runIdPrefix}review:${input.ready}` : null;
  const stored = await prisma.marketingStrategy.updateMany({
    where: {
      id: version.id,
      monthReview: before
        ? { equals: version.monthReview as Prisma.InputJsonValue }
        : { equals: Prisma.DbNull },
    },
    data: {
      monthReview: { ...review, ...(runId ? { rewriteRunId: runId } : {}) },
    },
  });
  if (stored.count === 0 || !runId) return;
  await input.startRewrite(
    cmoRewriteMessage({
      businessName: input.businessName,
      shares: cmoPillarShares(strategy.pillars, review),
      pieces: rewrite,
    }),
    runId,
  );
}
