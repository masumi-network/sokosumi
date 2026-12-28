import { Prisma } from "@sokosumi/database";
import {
  type BrandBrain,
  CMO_SOKO_BOT_VERSION_ID,
  type CmoCalendarEntry,
  type CmoPillar,
  cmoChecksPostFaults,
  cmoRevisedWritingSkills,
  cmoUsesEditorialCraft,
  getSokoBotVersion,
  judgedWritingRules,
  type MarketingStrategyPlan,
  SOCIAL_POSTS_PER_BATCH,
  WRITING_SKILLS,
  writingSkillsBrief,
} from "@sokosumi/soko-bot";
import {
  SOCIAL_POST_TEXT_LIMITS,
  type SocialPostProvider,
  socialPostTextLength,
  socialPostTextLimit,
} from "@sokosumi/utils";
import { z } from "zod";
import { notifyCusoLowCreditsAfterCharge } from "@/helpers/cuso-low-credit-notification";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { createCoreLogger } from "@/lib/evlog";
import {
  bannedCopyProblems,
  brandNameProblem,
  cutOpeningProblem,
  isYoutubeShortFormat,
  templateLabelProblem,
  youtubeTitleProblem,
} from "@/lib/social-post-writing";
import {
  evaluateWithJev,
  type JevAnswer,
  type JevQuestion,
} from "@/lib/soko-bot/jev";
import { readRecentCmoDailyNewsFacts } from "@/services/cmo-daily-news.service";
import {
  type CmoIndustryResearch,
  readCmoIndustry,
} from "@/services/cmo-industry.service";
import {
  CMO_SHARE_TOLERANCE,
  samePillar,
} from "@/services/cmo-plan-review.service";
import {
  buildJevBatchProductReference,
  CMO_PRODUCT_CONTEXT_REVIEW_MAX_PAGES,
  CMO_PRODUCT_CONTEXT_REVIEW_TIMEOUT_MS,
  type LoadedCmoProductContext,
  loadCmoProductContextForBatch,
} from "@/services/cmo-product-context.service";
import type { CmoSitePage } from "@/services/cmo-site-index";
import { readCmoSitePages } from "@/services/cmo-site-pages.service";
import { isMarketingFilePiece } from "@/services/marketing-strategy.service";
import { readMarketingPieceText } from "@/services/marketing-strategy-files.service";
import { otherClaimArgued } from "@/services/social-posts.service";
import { recordSokoBotCheckUsage } from "@/services/soko-bot-billing.service";
import {
  memeLines,
  shortOpeningProblem,
  weeklyCopyProblem,
} from "./cmo-post-formats";

/**
 * Once the month is made, Jev, a separate evaluation model, reads every
 * piece: which pillar it is really about, whether it follows its network's
 * writing skill, and whether it sounds like the brand. A calendar can hold
 * the pillars while the words drift to one favourite topic, and a month of
 * forty pieces drifts from the skills and the voice. Pieces still to come
 * that miss get one rewrite run; after it, Jev reads the month again for the
 * owner and nothing more is rewritten.
 */

/** Maximum resume passes for missing/failed Jev batches before closing the round. */
export const CMO_MONTH_REVIEW_MAX_RESUME_ATTEMPTS = 3;

/** Wait before treating a stored rewriteRunId with no SokoBotTurn row as crashed. */
export const CMO_REWRITE_DISPATCH_STALE_MS = 10 * 60_000;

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
  /** The active (or latest) rewrite run this review started, by its client turn id. */
  rewriteRunId: z.string().optional(),
  /** Timestamp when `rewriteRunId` was persisted, for detecting crashed dispatches with no turn row. */
  rewriteDispatchedAt: z.string().optional(),
  /** Piece ids in the currently dispatched rewrite chunk, so a crashed dispatch can retry it. */
  rewritePendingIds: z.array(z.string()).optional(),
  /** All chunked rewrite run ids started for round 1 (in dispatch order). */
  rewriteRunIds: z.array(z.string()).optional(),
  /** Remaining rewrite piece-id chunks waiting to run sequentially (1 chunk per turn). */
  rewriteQueue: z.array(z.array(z.string())).optional(),
  /** Entry ids whose Jev verdict was missing/failed and must resume before closing this round. */
  incomplete: z.array(z.string()).optional(),
  /** Number of resume attempts spent on `incomplete` in this round (capped at 3). */
  resumeAttempts: z.number().int().min(0).optional(),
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
/** A piece asks one question per rule, so a full-rubric batch holds 3 pieces; guardrail-only batches ask ~5 questions and safely hold 6. */
const PIECES_PER_CHECK = 3;
const PIECES_PER_GUARDRAIL_CHECK = 6;
/** cmo-v45's fault rules add two or three questions a piece, so its guardrail batches hold 4. */
const PIECES_PER_FAULT_CHECK = 4;
/** Below this Jev is not confident a piece holds the bar; raised from 0.35 so mediocre slop gets rewritten. */
export const CMO_MONTH_REVIEW_PASS_PROBABILITY = 0.55;
/** Bound concurrent Jev batches so big months never burst 100+ calls at once. */
export const CMO_MONTH_REVIEW_MAX_CONCURRENCY = 12;
const JEV_BATCH_TRIES = 2;
const JEV_RETRY_DELAY_MS = 50;

/** Crisp human-and-non-slop gate asked on legacy (cmo-v31 and older) full-rubric reviews. */
export const CMO_HUMAN_NON_SLOP_RULE =
  "It reads like a real founder or marketer of this business wrote it without wincing: natural first-person voice, no generic textbook advice, no third-person self-citation ('Brand's page states...'), no leaked prompt labels ('Hook:', 'Slide 1:') and no private fact-check notes or explanations of missing evidence. Keep required disclosures. Captions describe only what the visual mode can show. Graphic cards and generated pictures cannot document a real screen.";

/** Atomic guardrail 1 (cmo-v32+): blocks third-person self-citation and brochure copy while allowing direct first-person voice, natural product/plan/feature statements, and standalone educational/humor posts. */
export const CMO_GUARDRAIL_VOICE_POV_RULE =
  "It avoids third-person self-citation ('Brand's page states...', 'At Brand...', 'Brand offers...') and stiff third-person brochure copy; direct first-person voice ('we'/'our'), natural statements naming a plan, feature, or tool ('Starter is $167/mo', 'The CLI reads...'), and standalone educational or humor posts pass.";

/** Atomic guardrail 2 (cmo-v32+): clean publishable public copy with zero leaked prompt/visual meta-talk. */
export const CMO_GUARDRAIL_CLEAN_COPY_RULE =
  "Its public copy is ready to publish as-is, with no leaked prompt labels ('Hook:', 'Slide 1:', 'CTA:'), no internal visual or filming directions inside the public caption, and no private fact-check notes or explanations of missing evidence. Keep required disclosures. A generated illustration or graphic card cannot substantiate a claim to show screenshots. Check the caption against visualMode and the actual slide headlines.";

/** Crisp factual-grounding gate asked whenever `brandFacts` are attached. */
export const CMO_FACTUAL_GROUNDING_RULE =
  "Any specific number, price, trial length, customer attribution, or product claim matches the Brand Brain, site pages, industry research, strategy offer, or approved brief without inventing or contradicting facts. Check built-in versus optional workflows and that the linked page actually delivers the promised action.";

/**
 * cmo-v45 fault rules, from what a human reviewer fixed on 281 live posts.
 * Each names a fault, never a style: Jev must not push longer, more
 * explanatory or more salesy copy, so a short post in the founder's voice
 * passes them all.
 */
export const CMO_FAULT_NO_LEAK_RULE =
  "It says nothing the business would keep to itself: no internal plans, targets, outreach or prospect lists, fundraising or accelerator plans (for example 'the teams we want to meet through our accelerator'), private numbers or notes meant for the team. What the business already says in public passes.";

export const CMO_FAULT_NAMES_RULE =
  "A stranger who has never used the product understands every name in it: an internal feature, plan, program or tool name the reader would not know either says what it is in a few words or is replaced by what it does. The business's own name, its main product and common words pass. A short post passes; never ask for more explanation than one plain phrase.";

export const CMO_FAULT_VISUAL_MATCH_RULE =
  "Its caption and the words shown on its visual (headline, slideHeadlines, hookLine, script) agree: no different number, price, product, date, step order or claim between them, and the caption never describes something visualMode cannot show. A piece with no visual words passes.";

/** Added to the facts question on cmo-v45: claims about people in general need a source too. */
const CMO_FAULT_SOURCED_CLAIMS =
  " Also reject a claim about what most, many or a share of people, buyers or teams do, feel or need ('most sales teams…', '7 in 10 buyers…') unless brandFacts, the approved brief or a source the post names holds it.";

/** The fault rules a piece is asked; the visual rule only where the visual carries words. */
function faultRules(
  piece: Pick<CmoMadePiece, "script" | "hookLine" | "slideHeadlines">,
): string[] {
  const visualWords = Boolean(
    piece.script || piece.hookLine || piece.slideHeadlines?.length,
  );
  return [
    CMO_FAULT_NO_LEAK_RULE,
    CMO_FAULT_NAMES_RULE,
    ...(visualWords ? [CMO_FAULT_VISUAL_MATCH_RULE] : []),
  ];
}

/** cmo-v45: what code finds wrong in a made post, before Jev reads it. */
export function cmoPostFaultProblems(
  entry: Pick<CmoCalendarEntry, "channel" | "format">,
  text: string,
  brandName: string | null,
  /** The X account's tier: Premium posts may run past 280. */
  subscriptionType?: string | null,
): string[] {
  const problems: string[] = [];
  const misspelled = brandNameProblem(text, brandName);
  if (misspelled) problems.push(`it ${misspelled}`);
  const label = templateLabelProblem(text);
  if (label) problems.push(`it ${label}`);
  if (!Object.hasOwn(SOCIAL_POST_TEXT_LIMITS, entry.channel)) return problems;
  const provider = entry.channel as SocialPostProvider;
  const cut = cutOpeningProblem(provider, text, entry.format);
  if (cut) problems.push(cut);
  const length = socialPostTextLength(provider, text);
  const limit = socialPostTextLimit(provider, subscriptionType);
  if (provider === "x" && entry.format !== "thread" && length > limit)
    problems.push(
      `it is ${length} characters as X counts them (each link counts 23); keep it within ${limit}`,
    );
  return problems;
}

/** Revised writing skills Jev (legacy) and rewrite runs hold pieces to (includes CMO's specific LinkedIn skill). */
const CMO_REVIEW_WRITING_SKILLS = cmoRevisedWritingSkills(
  getSokoBotVersion(CMO_SOKO_BOT_VERSION_ID).skills,
  WRITING_SKILLS,
);

function rulesForPiece(
  piece: Pick<
    CmoMadePiece,
    "channel" | "format" | "script" | "hookLine" | "slideHeadlines"
  >,
  guardrailOnly = false,
  faultChecks = false,
): string[] {
  const faults = faultChecks ? faultRules(piece) : [];
  if (guardrailOnly) {
    return [
      CMO_GUARDRAIL_VOICE_POV_RULE,
      CMO_GUARDRAIL_CLEAN_COPY_RULE,
      ...faults,
    ];
  }
  return [
    ...new Set([
      ...judgedWritingRules(
        piece.channel,
        piece.format,
        CMO_REVIEW_WRITING_SKILLS,
      ),
      CMO_HUMAN_NON_SLOP_RULE,
      ...faults,
    ]),
  ];
}

export type CmoMadeSlide = {
  slide: number;
  /** Visible printed copy rendered onto the slide. */
  headline?: string;
  /** Private artist visual/composition direction (never public copy). */
  visualDirection?: string;
};

export interface CmoMadePiece {
  visualMode?: string;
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
  /** Visible printed words on carousel slides (graded as public copy). */
  slideHeadlines?: string[];
  /** Paired carousel slide headlines and visual directions for context. */
  slides?: CmoMadeSlide[];
  /** Approved calendar brief for owner-supplied launch or story context. */
  brief?: string;
  /** Approved calendar claim for factual grounding checks. */
  claim?: string;
  /** Approved calendar story context from the owner or plan. */
  story?: string;
  /** Content approach (educational, product-led, social-proof, promotional). */
  approach?: string;
  /** Assigned editorial framing angle, when present. */
  angle?: string;
  /** First comment attached to the Social post, when present. */
  firstComment?: string;
  /** Parent video entry id for cross-posted videoOf copies so product context inherits cleanly. */
  videoOf?: string;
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
              : channel === "youtube" && isYoutubeShortFormat(format, text)
                ? [youtubeTitleProblem(text)]
                : [];
  return problems.filter((problem) => problem !== null);
}

const UUID_ID_SCHEMA = z.string().uuid();

function extraCopyProblems(parts: {
  script?: string;
  hookLine?: string;
  slideHeadlines?: string[];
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
  for (const [index, headline] of (parts.slideHeadlines ?? []).entries()) {
    check(`slide ${index + 1} headline`, headline);
  }
  return [...new Set(problems)];
}

/** The month's made pieces and their words: a post's text (including videoOf captions, scripts, visible slide headlines, firstComment) or a file's. */
async function madePieces(
  version: { id: string },
  calendar: readonly CmoCalendarEntry[],
  /** cmo-v45: the brand's name, for the code half of the fault checks. */
  faultChecks?: { brandName: string | null },
): Promise<CmoMadePiece[]> {
  const made = calendar.filter(
    (entry) =>
      entry.status !== "skipped" &&
      (isMarketingFilePiece(entry)
        ? Boolean(entry.fileId)
        : Boolean(entry.draft)),
  );
  // Only query materialized SocialPost UUIDs belonging to this approved strategy;
  // unmaterialized planning slugs would reject PostgreSQL's @db.Uuid filter.
  const socialPostIds = made.flatMap((entry) => {
    if (isMarketingFilePiece(entry)) return [];
    const candidate = entry.socialPostId ?? entry.id;
    return UUID_ID_SCHEMA.safeParse(candidate).success ? [candidate] : [];
  });
  const firstCommentById = new Map<string, string>();
  const subscriptionById = new Map<string, string | null>();
  if (socialPostIds.length > 0 && prisma.socialPost?.findMany) {
    try {
      const rows = await prisma.socialPost.findMany({
        where: {
          marketingStrategyId: version.id,
          id: { in: [...new Set(socialPostIds)] },
        },
        select: {
          id: true,
          firstComment: true,
          socialConnection: { select: { subscriptionType: true } },
        },
      });
      for (const row of rows ?? []) {
        subscriptionById.set(
          row.id,
          row.socialConnection?.subscriptionType ?? null,
        );
        const comment = row.firstComment?.trim();
        if (comment) firstCommentById.set(row.id, comment);
      }
    } catch (error) {
      createCoreLogger({
        operation: "cmo_month_review_first_comments",
        marketingStrategy: { id: version.id },
        error: error instanceof Error ? error.message : String(error),
      }).emit();
    }
  }
  const pieces = await Promise.all(
    made.map(async (entry, index): Promise<CmoMadePiece | null> => {
      const text = isMarketingFilePiece(entry)
        ? await readMarketingPieceText(version, entry.id).catch(() => null)
        : (entry.draft ?? null);
      if (!text?.trim()) return null;
      const script = entry.script?.trim() || undefined;
      const hookLine = entry.hookLine?.trim() || undefined;
      const slideHeadlines = entry.slideHeadlines
        ?.map((line) => line.trim())
        .filter((line) => line.length > 0);
      const slideCount = Math.max(
        entry.slides?.length ?? 0,
        entry.slideHeadlines?.length ?? 0,
      );
      const slides: CmoMadeSlide[] | undefined =
        slideCount > 0
          ? Array.from({ length: slideCount }, (_, idx) => {
              const headline = entry.slideHeadlines?.[idx]?.trim();
              const visualDirection = entry.slides?.[idx]?.trim();
              return {
                slide: idx + 1,
                ...(headline ? { headline } : {}),
                ...(visualDirection ? { visualDirection } : {}),
              };
            }).filter((item) => item.headline || item.visualDirection)
          : undefined;
      const postKey = entry.socialPostId ?? entry.id;
      const firstComment = !isMarketingFilePiece(entry)
        ? firstCommentById.get(postKey)
        : undefined;
      const brief = entry.brief?.trim() || undefined;
      const claim = entry.claim?.trim() || undefined;
      const story = entry.story?.trim() || undefined;
      return {
        id: entry.id,
        channel: entry.channel,
        format: entry.format,
        visualMode:
          entry.imageTreatment ?? entry.shortFormat ?? entry.pictureKind,
        title: entry.title,
        text: text.slice(0, READ_CHARS),
        ...(script ? { script: script.slice(0, READ_CHARS) } : {}),
        ...(hookLine ? { hookLine } : {}),
        ...(slideHeadlines?.length ? { slideHeadlines } : {}),
        ...(slides?.length ? { slides } : {}),
        ...(brief ? { brief: brief.slice(0, 600) } : {}),
        ...(claim ? { claim: claim.slice(0, 300) } : {}),
        ...(story ? { story: story.slice(0, 400) } : {}),
        ...(entry.approach ? { approach: entry.approach } : {}),
        ...(entry.angle ? { angle: entry.angle } : {}),
        ...(firstComment ? { firstComment: firstComment.slice(0, 500) } : {}),
        ...(entry.videoOf ? { videoOf: entry.videoOf, skipPillar: true } : {}),
        problems: [
          ...cmoCountedProblems(entry.channel, entry.format, text),
          ...(faultChecks && !isMarketingFilePiece(entry)
            ? cmoPostFaultProblems(
                entry,
                text,
                faultChecks.brandName,
                subscriptionById.get(postKey),
              )
            : []),
          ...[
            weeklyCopyProblem(entry, made.slice(0, index)),
            !entry.videoOf && (script || hookLine)
              ? shortOpeningProblem(script, hookLine)
              : null,
            entry.angle === "industry_humor" &&
            entry.format === "image" &&
            !memeLines(text).length
              ? "Write the buyer situation and meme punchline on separate lines."
              : null,
          ].filter((problem): problem is string => !!problem),
          ...extraCopyProblems({
            script,
            hookLine,
            slideHeadlines,
            firstComment,
          }),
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
const TOP_LEVEL_PROFILE_KEYS = new Set([
  "proof",
  "pricing",
  "customers",
  "reputation",
]);
const REVIEW_DIRECTORY_HOSTS = new Set([
  "g2.com",
  "capterra.com",
  "trustpilot.com",
  "trustradius.com",
  "glassdoor.com",
  "reddit.com",
  "producthunt.com",
  "yelp.com",
  "tripadvisor.com",
  "thefork.com",
  "amazon.com",
]);
const SHARED_PLATFORM_HOSTS = new Set([
  ...REVIEW_DIRECTORY_HOSTS,
  "x.com",
  "twitter.com",
  "linkedin.com",
  "instagram.com",
  "facebook.com",
  "fb.com",
  "youtube.com",
  "youtu.be",
  "tiktok.com",
  "threads.net",
  "pinterest.com",
  "google.com",
  "quora.com",
  "medium.com",
  "substack.com",
  "github.com",
  "apple.com",
]);

function matchesHostSet(host: string, hosts: ReadonlySet<string>): boolean {
  for (const candidate of hosts) {
    if (host === candidate || host.endsWith(`.${candidate}`)) return true;
  }
  return false;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesPathToken(pathname: string, token: string): boolean {
  return (
    token.length >= 3 &&
    new RegExp(`(?:^|[^a-z0-9])${escapeRegex(token)}(?:$|[^a-z0-9])`).test(
      pathname,
    )
  );
}

function extractHostname(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

function extractPathname(url: string | undefined): string {
  if (!url) return "";
  try {
    return new URL(url).pathname.toLowerCase();
  } catch {
    return "";
  }
}

function slugifyToken(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function isCompetitorQuote(
  quote: { quote: string; sourceUrl?: string },
  competitorHosts: ReadonlySet<string>,
  competitorSlugs: readonly string[],
  ownHosts: ReadonlySet<string>,
): boolean {
  if (
    /^\s*(?:\[|\()?competitor(?:\s+review|\s+buyer)?[:)\]]/i.test(quote.quote)
  ) {
    return true;
  }
  const host = extractHostname(quote.sourceUrl);
  if (!host) return false;
  if (
    matchesHostSet(host, competitorHosts) &&
    !matchesHostSet(host, ownHosts)
  ) {
    return true;
  }
  if (quote.sourceUrl && matchesHostSet(host, REVIEW_DIRECTORY_HOSTS)) {
    const pathname = extractPathname(quote.sourceUrl);
    const ownMatched = [...ownHosts].some((own) => {
      const root = own.split(".")[0] ?? "";
      return matchesPathToken(pathname, root);
    });
    if (
      !ownMatched &&
      competitorSlugs.some((slug) => matchesPathToken(pathname, slug))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * What the pieces' facts are checked against: what the business sells, charges,
 * has proven, pending owner corrections, populated Brand Brain profile facts,
 * documented site pages, sourced industry research, and the approved plan's offer.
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
    competitorBuyerQuotes?: string[];
    pendingCorrections?: {
      section: string;
      note: string;
      overrides?: string;
    }[];
    profileFacts?: Record<
      string,
      { answer: string; facts: string[]; ownerCorrection?: string }
    >;
    sitePages?: Pick<CmoSitePage, "url" | "title" | "facts" | "purpose">[];
    industryResearch?: { id: string; point: string; sourceTitle: string }[];
    planOffer: MarketingStrategyPlan["offer"];
  };

function formatSitePagesForFacts(
  pages:
    | readonly Pick<CmoSitePage, "url" | "title" | "facts" | "purpose">[]
    | null
    | undefined,
): NonNullable<CmoBrandFacts["sitePages"]> | undefined {
  if (!pages?.length) return undefined;
  const items = pages
    .slice(0, MAX_SITE_FACT_PAGES)
    .map((page) => ({
      url: page.url,
      title: page.title,
      purpose: page.purpose,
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
  citedIds?: ReadonlySet<string>,
): NonNullable<CmoBrandFacts["industryResearch"]> | undefined {
  if (!items?.length) return undefined;
  const kept: Pick<
    CmoIndustryResearch["items"][number],
    "id" | "point" | "sourceTitle"
  >[] = [];
  const seen = new Set<string>();
  for (const item of items.slice(0, MAX_INDUSTRY_FACT_ITEMS)) {
    kept.push(item);
    seen.add(item.id);
  }
  if (citedIds && citedIds.size > 0) {
    for (const item of items) {
      if (citedIds.has(item.id) && !seen.has(item.id)) {
        kept.push(item);
        seen.add(item.id);
      }
    }
  }
  return kept.map((item) => ({
    id: item.id,
    point: item.point,
    sourceTitle: item.sourceTitle,
  }));
}

const attemptedResearchByFacts = new WeakMap<
  object,
  { sitePages: boolean; industry: boolean; dailyNews: boolean }
>();
const rawSitePagesByFacts = new WeakMap<object, readonly CmoSitePage[]>();

function isFullSitePage(
  page: Pick<CmoSitePage, "url" | "title" | "facts" | "purpose">,
): page is CmoSitePage {
  return "noteFileId" in page && "summary" in page;
}

export function cmoBrandFacts(
  brain: BrandBrain,
  planOffer: MarketingStrategyPlan["offer"],
  extra?: {
    sitePages?:
      | readonly Pick<CmoSitePage, "url" | "title" | "facts" | "purpose">[]
      | null;
    industry?:
      | readonly Pick<
          CmoIndustryResearch["items"][number],
          "id" | "point" | "sourceTitle"
        >[]
      | null;
    /** Optional calendar `sourceIds` so cited items beyond index 30 stay grounded in Jev. */
    citedIndustryIds?: ReadonlySet<string>;
  },
): CmoBrandFacts {
  const profileFacts: Record<
    string,
    { answer: string; facts: string[]; ownerCorrection?: string }
  > = {};
  const pendingCorrections: {
    section: string;
    note: string;
    overrides?: string;
  }[] = [];
  for (const [key, section] of Object.entries(brain.profile ?? {})) {
    if (!section) continue;
    const ownerCorrection =
      section.fix && !section.fix.fixed ? section.fix.note.trim() : "";
    if (ownerCorrection) {
      pendingCorrections.push({ section: key, note: ownerCorrection });
    }
    if (TOP_LEVEL_PROFILE_KEYS.has(key)) continue;
    const answer = section.answer?.trim() ?? "";
    const facts = (section.findings ?? [])
      .filter((finding) => finding.evidence !== "inference")
      .map((finding) => finding.point?.trim())
      .filter((point): point is string => Boolean(point))
      .slice(0, MAX_PROFILE_FACTS_PER_SECTION);
    if (answer || facts.length > 0 || ownerCorrection) {
      profileFacts[key] = {
        answer,
        facts,
        ...(ownerCorrection ? { ownerCorrection } : {}),
      };
    }
  }
  for (const question of brain.questions ?? []) {
    if (question.answer === "no" && question.corrected !== true) {
      const note =
        question.note?.trim() ||
        (question.statement?.trim()
          ? `Owner rejected: ${question.statement.trim()}`
          : "");
      if (note) {
        pendingCorrections.push({
          section: question.section ?? "general",
          note,
          ...(question.statement ? { overrides: question.statement } : {}),
        });
      }
    }
  }
  const ownHosts = new Set(
    [
      ...(brain.channels ?? []).map((channel) => channel.url),
      ...(brain.offers ?? []).map((offer) => offer.url),
      ...(extra?.sitePages ?? []).map((page) => page.url),
    ]
      .map((url) => extractHostname(url))
      .filter(
        (host): host is string =>
          host !== null && !matchesHostSet(host, SHARED_PLATFORM_HOSTS),
      ),
  );
  const rivals = [...(brain.competitors ?? []), ...(brain.alternatives ?? [])];
  const competitorHosts = new Set(
    rivals
      .map((rival) => extractHostname(rival.url))
      .filter(
        (host): host is string =>
          host !== null && !matchesHostSet(host, SHARED_PLATFORM_HOSTS),
      ),
  );
  const competitorSlugs = [
    ...new Set([
      ...rivals
        .map((rival) => slugifyToken(rival.name))
        .filter((slug) => slug.length >= 3),
      ...[...competitorHosts]
        .map((host) => slugifyToken(host.split(".")[0] ?? ""))
        .filter((slug) => slug.length >= 3),
    ]),
  ];
  const customerQuotes: string[] = [];
  const competitorBuyerQuotes: string[] = [];
  for (const quote of brain.voiceOfCustomer ?? []) {
    if (isCompetitorQuote(quote, competitorHosts, competitorSlugs, ownHosts)) {
      competitorBuyerQuotes.push(quote.quote);
    } else {
      customerQuotes.push(quote.quote);
    }
  }
  const sitePages = formatSitePagesForFacts(extra?.sitePages);
  const industryResearch = formatIndustryForFacts(
    extra?.industry,
    extra?.citedIndustryIds,
  );
  const facts: CmoBrandFacts = {
    summary: brain.summary,
    products: brain.products,
    offers: brain.offers,
    customerQuotes,
    ...(competitorBuyerQuotes.length > 0 ? { competitorBuyerQuotes } : {}),
    ...(pendingCorrections.length > 0 ? { pendingCorrections } : {}),
    proof: brain.profile?.proof,
    pricing: brain.profile?.pricing,
    customers: brain.profile?.customers,
    reputation: brain.profile?.reputation,
    ...(Object.keys(profileFacts).length > 0 ? { profileFacts } : {}),
    ...(sitePages ? { sitePages } : {}),
    ...(industryResearch ? { industryResearch } : {}),
    planOffer,
  };
  if (extra) {
    attemptedResearchByFacts.set(facts, {
      sitePages: "sitePages" in extra,
      industry: "industry" in extra,
      dailyNews: false,
    });
    const fullPages = (extra.sitePages ?? []).filter(isFullSitePage);
    if (fullPages.length > 0) {
      rawSitePagesByFacts.set(facts, fullPages);
    }
  }
  return facts;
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
  /** Optional crawled site-page excerpts shared with Step 5A so Jev stays grounded. */
  productContext?: LoadedCmoProductContext | null;
  /**
   * When true (cmo-v32+), Jev acts strictly as a guardrail (pillar, first-person POV,
   * clean publishable copy, voice don't-rules, and factual grounding) rather than a
   * subjective writing-style judge, batching 6 pieces per call instead of 3.
   */
  guardrailOnly?: boolean;
  /** cmo-v45: also ask the fault rules and hold claims about people in general to a source. */
  faultChecks?: boolean;
  pieces: readonly CmoMadePiece[];
  maxConcurrency?: number;
  retryDelayMs?: number;
}): Promise<
  Pick<CmoMonthReview, "pieces" | "writing"> & {
    costUsd: number;
    failedBatches?: number;
    incomplete?: string[];
  }
> {
  const { pillars, voice, facts } = input;
  const guardrailOnly = input.guardrailOnly === true;
  const faultChecks = input.faultChecks === true;
  const batchSize = guardrailOnly
    ? faultChecks
      ? PIECES_PER_FAULT_CHECK
      : PIECES_PER_GUARDRAIL_CHECK
    : PIECES_PER_CHECK;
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
  for (let index = 0; index < input.pieces.length; index += batchSize)
    batches.push(input.pieces.slice(index, index + batchSize));

  const runBatch = async (batch: CmoMadePiece[]) => {
    const pieceRules = batch.map((piece) =>
      rulesForPiece(piece, guardrailOnly, faultChecks),
    );
    const { productReference, pagePathsByPieceId } =
      buildJevBatchProductReference(
        batch,
        input.productContext,
        guardrailOnly ? PIECES_PER_GUARDRAIL_CHECK : undefined,
      );
    const hasProductReference = Object.keys(productReference).length > 0;
    const hasExtras = (piece: CmoMadePiece) =>
      Boolean(
        piece.script ||
          piece.hookLine ||
          piece.slideHeadlines?.length ||
          piece.firstComment,
      );
    const questions = Object.fromEntries(
      batch.flatMap((piece, index): [string, JevQuestion][] => {
        const subject = hasExtras(piece)
          ? `piece ${index} (its visible public copy: text plus any script, hookLine, slideHeadlines and firstComment; ignore artist visualDirection notes)`
          : `the text of piece ${index}`;
        const evidence = hasProductReference
          ? "brandFacts and productReference"
          : "brandFacts";
        const factsInstructions = `Is ${subject} consistent with ${evidence}? Check prices, trial terms, numbers, customer attribution, built-in versus optional capabilities and whether the linked page purpose supports the promised action. The approvedBrief/approvedClaim/approvedStory can support specifics but cannot override contradictory site evidence or owner corrections. General advice, opinions, creative hooks and obvious satire pass without sourcing. Reject unsupported factual claims.${faultChecks ? CMO_FAULT_SOURCED_CLAIMS : ""}`;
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
                    instructions: guardrailOnly
                      ? `Does ${subject} respect the brand voice's don't rules and avoid breaking any explicit tone boundary?`
                      : `Does ${subject} sound like the brand voice (its tone, its do rules and its examples) and break none of its don't rules?`,
                  },
                ] satisfies [string, JevQuestion],
              ]
            : []),
          ...(facts
            ? [
                [
                  `facts${index}`,
                  {
                    type: "boolean",
                    instructions: factsInstructions,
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
      ...(hasProductReference ? { productReference } : {}),
      pieces: batch.map((piece, index) => {
        const pagePaths = pagePathsByPieceId.get(piece.id);
        return {
          piece: index,
          network: piece.channel,
          format: piece.format,
          visualMode: piece.visualMode,
          title: piece.title,
          text: piece.text,
          ...(piece.brief ? { approvedBrief: piece.brief.slice(0, 600) } : {}),
          ...(piece.claim ? { approvedClaim: piece.claim.slice(0, 300) } : {}),
          ...(piece.story ? { approvedStory: piece.story.slice(0, 400) } : {}),
          ...(piece.approach ? { approach: piece.approach } : {}),
          ...(piece.angle ? { angle: piece.angle } : {}),
          ...(pagePaths?.length ? { pagePaths } : {}),
          ...(piece.script ? { script: piece.script } : {}),
          ...(piece.hookLine ? { hookLine: piece.hookLine } : {}),
          ...(piece.slideHeadlines?.length
            ? { slideHeadlines: piece.slideHeadlines }
            : {}),
          ...(piece.slides?.length ? { slides: piece.slides } : {}),
          ...(piece.firstComment ? { firstComment: piece.firstComment } : {}),
        };
      }),
    };
    const collected = new Map<string, JevAnswer>();
    let batchCost = 0;
    const allQuestionKeys = Object.keys(questions);
    for (let attempt = 1; attempt <= JEV_BATCH_TRIES; attempt++) {
      const pendingEntries = Object.entries(questions).filter(
        ([key]) => !collected.has(key),
      );
      if (pendingEntries.length === 0) break;
      try {
        const { answers, costUsd } = await evaluateWithJev({
          state,
          questions: Object.fromEntries(pendingEntries),
          timeoutMs: 30_000,
          purpose: "cmo",
        });
        batchCost += costUsd;
        for (const [key, answer] of answers) {
          const valid = key.startsWith("pillar")
            ? answer.type === "choice"
            : answer.type === "boolean";
          if (valid) collected.set(key, answer);
        }
        if (allQuestionKeys.every((key) => collected.has(key))) break;
      } catch {
        // Retry below on transient Jev errors or missing answers.
      }
      if (attempt < JEV_BATCH_TRIES && retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    }

    const read: [string, string | null][] = [];
    const writing: [string, CmoMonthReview["writing"][string]][] = [];
    const incomplete: string[] = [];
    batch.forEach((piece, index) => {
      const needsPillar = pillars.length > 0 && !piece.skipPillar;
      const pillarAnswer = collected.get(`pillar${index}`);
      const hasPillar = !needsPillar || pillarAnswer?.type === "choice";
      if (needsPillar && pillarAnswer?.type === "choice") {
        const pillar = pillars[Number(pillarAnswer.choice.slice(1))];
        read.push([
          piece.id,
          pillarAnswer.choice === "none" ? null : (pillar?.name ?? null),
        ]);
      }
      const verdicts = pieceRules[index]!.map((rule, ruleIndex) => ({
        rule,
        pass: passes(collected, `rule${index}_${ruleIndex}`),
      }));
      const hasAllRules = verdicts.every((verdict) => verdict.pass !== null);
      const voicePass = voice ? passes(collected, `voice${index}`) : true;
      const hasVoice = !voice || voicePass !== null;
      const factsPass = facts ? passes(collected, `facts${index}`) : true;
      const hasFacts = !facts || factsPass !== null;
      const complete = hasPillar && hasAllRules && hasVoice && hasFacts;
      const missed = [
        ...verdicts
          .filter((verdict) => verdict.pass === false)
          .map((verdict) => verdict.rule),
        ...(factsPass === false ? [CMO_FACTUAL_GROUNDING_RULE] : []),
      ];
      if (complete) {
        writing.push([
          piece.id,
          {
            followsSkill: missed.length === 0,
            missed,
            soundsLikeBrand: voicePass ?? true,
            problems: piece.problems,
          },
        ]);
      } else {
        incomplete.push(piece.id);
        // Never award a pass when any required Jev verdict is missing; keep
        // observed failures and deterministic problems so nothing is lost.
        if (
          missed.length > 0 ||
          voicePass === false ||
          piece.problems.length > 0
        ) {
          writing.push([
            piece.id,
            {
              followsSkill: false,
              missed,
              soundsLikeBrand: voicePass === false ? false : true,
              problems: piece.problems,
            },
          ]);
        }
      }
    });
    return {
      read,
      writing,
      incomplete,
      costUsd: batchCost,
      failed: incomplete.length > 0,
    };
  };

  const results = await runBounded(
    batches.map((batch) => () => runBatch(batch)),
    concurrency,
  );
  const failedBatches = results.filter((result) => result.failed).length;
  const incomplete = results.flatMap((result) => result.incomplete);
  return {
    pieces: Object.fromEntries(results.flatMap((result) => result.read)),
    writing: Object.fromEntries(results.flatMap((result) => result.writing)),
    costUsd: results.reduce((sum, result) => sum + result.costUsd, 0),
    ...(failedBatches > 0 ? { failedBatches } : {}),
    ...(incomplete.length > 0 ? { incomplete } : {}),
  };
}

/** Maximum flagged pieces handled by one rewrite turn to prevent single-shot timeouts. */
export const CMO_REWRITE_CHUNK_SIZE = 12;

/**
 * Splits flagged pieces into bounded rewrite batches (grouped by channel in
 * date order so each batch shares network writing skills and stays well inside
 * a turn's step and time budget).
 */
export function cmoRewriteChunks(
  pieces: readonly CmoPieceToRewrite[],
  chunkSize = CMO_REWRITE_CHUNK_SIZE,
): CmoPieceToRewrite[][] {
  if (pieces.length === 0) return [];
  const limit = Math.max(1, chunkSize);
  const byChannel = new Map<string, CmoPieceToRewrite[]>();
  const ordered = [...pieces].sort(
    (a, b) =>
      a.channel.localeCompare(b.channel) ||
      `${a.date}${a.time ?? ""}${a.id}`.localeCompare(
        `${b.date}${b.time ?? ""}${b.id}`,
      ),
  );
  for (const piece of ordered) {
    byChannel.set(piece.channel, [
      ...(byChannel.get(piece.channel) ?? []),
      piece,
    ]);
  }
  const chunks: CmoPieceToRewrite[][] = [];
  let tail: CmoPieceToRewrite[] = [];
  for (const group of byChannel.values()) {
    for (let index = 0; index < group.length; index += limit) {
      const slice = group.slice(index, index + limit);
      if (slice.length === limit) {
        chunks.push(slice);
      } else if (tail.length + slice.length <= limit) {
        tail.push(...slice);
      } else {
        if (tail.length > 0) chunks.push(tail);
        tail = [...slice];
      }
    }
  }
  if (tail.length > 0) chunks.push(tail);
  return chunks;
}

const MEDIA_PLANNING_REASON_RE =
  /\b(?:its script|its hookLine|slide \d+ headline)\b/i;

/** The rewrite run's brief: each piece with what to fix, and the skills to fix it by. */
export function cmoRewriteMessage(input: {
  businessName: string;
  shares: readonly CmoPillarShare[];
  pieces: readonly CmoPieceToRewrite[];
  chunk?: { index: number; total: number };
}): string {
  // The shares only matter to Cuso when a piece here is off its pillar.
  const off = input.pieces.some((piece) => piece.offPillar)
    ? input.shares.filter(
        (share) => Math.abs(share.made - share.planned) > CMO_SHARE_TOLERANCE,
      )
    : [];
  const batchSuffix =
    input.chunk && input.chunk.total > 1
      ? ` (batch ${input.chunk.index} of ${input.chunk.total})`
      : "";
  const hasMediaPlanningFixes = input.pieces.some((piece) =>
    piece.reasons.some((reason) => MEDIA_PLANNING_REASON_RE.test(reason)),
  );
  return [
    `Background run: rewrite pieces in ${input.businessName}'s month${batchSuffix}`,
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
    `A Social post's caption or firstComment (by its id): get_social_post for its revision, then update_social_posts with the posts to fix, at most ${SOCIAL_POSTS_PER_BATCH} a call.${hasMediaPlanningFixes ? " A video script, hookLine or carousel slideHeadlines cannot be edited with update_social_posts: save_strategy part pieces with that entry's id and the fixed script, hookLine or slideHeadlines so Core regenerates its media." : ""} Any other piece: save_strategy part pieces with that entry's id and its new draft.`,
    "",
    `Pieces (${input.pieces.length}):`,
    ...input.pieces.map((piece) => {
      const mediaNote = piece.reasons.some((reason) =>
        MEDIA_PLANNING_REASON_RE.test(reason),
      )
        ? " [update script/hookLine/slideHeadlines via save_strategy part pieces]"
        : "";
      return `- ${piece.id} · ${piece.channel}/${piece.format} · "${piece.title}" · ${piece.reasons.join("; ")}${mediaNote}`;
    }),
    "",
    writingSkillsBrief(
      input.pieces.map((piece) => piece.channel),
      CMO_REVIEW_WRITING_SKILLS,
    ),
    "",
    "Then end with DONE: and one sentence for the owner. A reply without DONE: is treated as a progress note and you will be asked to continue.",
  ].join("\n");
}

export function cmoMonthReviewNeedsFacts(
  monthReview: unknown,
  runs: readonly { clientTurnId: string; status: string }[],
): boolean {
  const before = parseCmoMonthReview(monthReview);
  if (!before) return true;
  if (before.incomplete?.length) return true;
  if (before.round === 2 || !before.rewriteRunId) return false;
  const run = runs.find(
    (candidate) => candidate.clientTurnId === before.rewriteRunId,
  );
  if (
    !run ||
    ["STARTING", "RUNNING", "CANCEL_REQUESTED"].includes(run.status)
  ) {
    return false;
  }
  if (before.rewriteQueue && before.rewriteQueue.length > 0) return false;
  return true;
}

async function enrichFactsForVersion(
  versionId: string,
  facts: CmoBrandFacts | null | undefined,
  projectId?: string,
  citedIndustryIds?: ReadonlySet<string>,
): Promise<CmoBrandFacts | null | undefined> {
  if (!facts) return facts;
  const attempted = attemptedResearchByFacts.get(facts);
  const needSite = !facts.sitePages && !attempted?.sitePages;
  const needIndustry = !facts.industryResearch && !attempted?.industry;
  const needDailyNews = !attempted?.dailyNews;
  if (!needSite && !needIndustry && !needDailyNews) return facts;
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
  const [site, industry, dailyNewsFacts] = await Promise.all([
    needSite
      ? readCmoSitePages(resolvedProjectId).catch(() => null)
      : Promise.resolve(null),
    needIndustry
      ? readCmoIndustry(resolvedProjectId).catch(() => null)
      : Promise.resolve(null),
    needDailyNews
      ? readRecentCmoDailyNewsFacts(resolvedProjectId).catch(() => [])
      : Promise.resolve([]),
  ]);
  const sitePages = facts.sitePages ?? formatSitePagesForFacts(site?.pages);
  const baseIndustry =
    facts.industryResearch ??
    formatIndustryForFacts(industry?.items, citedIndustryIds) ??
    [];
  const seenIndustryIds = new Set(baseIndustry.map((item) => item.id));
  const combinedIndustryResearch = [
    ...baseIndustry,
    ...dailyNewsFacts.filter((item) => !seenIndustryIds.has(item.id)),
  ];
  const industryResearch =
    combinedIndustryResearch.length > 0 ? combinedIndustryResearch : undefined;
  const enriched: CmoBrandFacts = {
    ...facts,
    ...(sitePages ? { sitePages } : {}),
    ...(industryResearch ? { industryResearch } : {}),
  };
  attemptedResearchByFacts.set(enriched, {
    sitePages: attempted?.sitePages || needSite,
    industry: attempted?.industry || needIndustry,
    dailyNews: attempted?.dailyNews || needDailyNews,
  });
  const cachedPages = site?.pages ?? rawSitePagesByFacts.get(facts);
  if (cachedPages && cachedPages.length > 0) {
    rawSitePagesByFacts.set(enriched, cachedPages);
  }
  return enriched;
}

/**
 * Reviews a made month once, and once more after its rewrite run(s).
 * `startRewrite` starts each rewrite chunk under its own id (bounded by
 * `rewriteChunkSize`, defaulting to `CMO_REWRITE_CHUNK_SIZE`) sequentially so
 * large months never time out in a single 50-post rewrite turn. Safe to call
 * from any sync: a review another caller already stored is left alone.
 */
export async function advanceCmoMonthReview(input: {
  sokoBotId: string;
  projectId?: string;
  /** Bot version id so cmo-v32+ receives product-page context while cmo-v31 and older stay unchanged. */
  versionId?: string | null;
  businessName: string;
  version: { id: string; monthReview: unknown };
  strategy: Pick<MarketingStrategyPlan, "pillars" | "calendar">;
  voice: BrandBrain["voice"] | null;
  facts?: CmoBrandFacts | null;
  runs: readonly { clientTurnId: string; status: string }[];
  runIdPrefix: string;
  ready: number;
  now: Date;
  rewriteChunkSize?: number;
  startRewrite: (message: string, clientTurnId: string) => Promise<unknown>;
}): Promise<"done" | "pending"> {
  const { version, strategy, now } = input;
  const before = parseCmoMonthReview(version.monthReview);
  const resuming = Boolean(before?.incomplete?.length);
  const hasQueuedRewrites = Boolean(before?.rewriteQueue?.length);
  if (
    before &&
    !resuming &&
    (before.round === 2 || (!before.rewriteRunId && !hasQueuedRewrites))
  )
    return "done";
  if (before && !resuming) {
    const run = before.rewriteRunId
      ? input.runs.find(
          (candidate) => candidate.clientTurnId === before.rewriteRunId,
        )
      : undefined;
    if (
      run &&
      ["STARTING", "RUNNING", "CANCEL_REQUESTED"].includes(run.status)
    ) {
      return "pending";
    }
    if (before.rewriteRunId && !run) {
      const dispatchedAtMs = Date.parse(
        before.rewriteDispatchedAt ?? before.checkedAt,
      );
      if (
        !Number.isNaN(dispatchedAtMs) &&
        now.getTime() - dispatchedAtMs < CMO_REWRITE_DISPATCH_STALE_MS
      ) {
        return "pending";
      }
      // Process crashed between CAS-saving rewriteRunId and creating the turn:
      // re-dispatch the pending chunk idempotently under the same run id
      // (falling back to the first rewrite chunk on legacy rows without
      // rewritePendingIds). No rollback on catch: refreshed rewriteDispatchedAt
      // enforces a 10-minute backoff before the next retry.
      const pendingById = new Map(
        cmoPiecesToRewrite(strategy, before, now).map((piece) => [
          piece.id,
          piece,
        ]),
      );
      const retryPieces =
        before.rewritePendingIds && before.rewritePendingIds.length > 0
          ? before.rewritePendingIds.flatMap((id) => {
              const piece = pendingById.get(id);
              return piece ? [piece] : [];
            })
          : (cmoRewriteChunks(
              [...pendingById.values()],
              input.rewriteChunkSize ?? CMO_REWRITE_CHUNK_SIZE,
            )[0] ?? []);
      if (retryPieces.length > 0) {
        const startedIds = before.rewriteRunIds ?? [before.rewriteRunId];
        const totalChunks =
          startedIds.length + (before.rewriteQueue?.length ?? 0);
        const refreshed: CmoMonthReview = {
          ...before,
          rewriteDispatchedAt: now.toISOString(),
          rewritePendingIds: retryPieces.map((piece) => piece.id),
        };
        const updated = await prisma.marketingStrategy.updateMany({
          where: {
            id: version.id,
            monthReview: {
              equals: version.monthReview as Prisma.InputJsonValue,
            },
          },
          data: { monthReview: refreshed },
        });
        if (updated.count === 0) return "pending";
        await input.startRewrite(
          cmoRewriteMessage({
            businessName: input.businessName,
            shares: cmoPillarShares(strategy.pillars, before),
            pieces: retryPieces,
            ...(totalChunks > 1
              ? { chunk: { index: startedIds.length, total: totalChunks } }
              : {}),
          }),
          before.rewriteRunId,
        );
        return "pending";
      }
    }
    // Dispatch the next queued rewrite chunk (without re-running Jev) before Round 2.
    if (before.rewriteQueue && before.rewriteQueue.length > 0) {
      const pendingById = new Map(
        cmoPiecesToRewrite(strategy, before, now).map((piece) => [
          piece.id,
          piece,
        ]),
      );
      let queueIndex = 0;
      let nextPieces: CmoPieceToRewrite[] = [];
      while (queueIndex < before.rewriteQueue.length) {
        const ids = before.rewriteQueue[queueIndex] ?? [];
        queueIndex += 1;
        nextPieces = ids.flatMap((id) => {
          const piece = pendingById.get(id);
          return piece ? [piece] : [];
        });
        if (nextPieces.length > 0) break;
      }
      if (nextPieces.length > 0) {
        const startedIds = before.rewriteRunIds
          ? before.rewriteRunIds
          : before.rewriteRunId
            ? [before.rewriteRunId]
            : [];
        const nextIndex = startedIds.length + 1;
        const remainingQueue = before.rewriteQueue.slice(queueIndex);
        const totalChunks = startedIds.length + 1 + remainingQueue.length;
        const multiChunk = totalChunks > 1;
        const nextRunId = multiChunk
          ? `${input.runIdPrefix}review:${input.ready}:${nextIndex}`
          : `${input.runIdPrefix}review:${input.ready}`;
        const nextReview: CmoMonthReview = {
          ...before,
          rewriteRunId: nextRunId,
          rewriteDispatchedAt: now.toISOString(),
          rewritePendingIds: nextPieces.map((piece) => piece.id),
          ...(multiChunk ? { rewriteRunIds: [...startedIds, nextRunId] } : {}),
          ...(remainingQueue.length > 0
            ? { rewriteQueue: remainingQueue }
            : { rewriteQueue: undefined }),
        };
        const { rewriteQueue, ...withoutEmptyQueue } = nextReview;
        const persisted = rewriteQueue
          ? nextReview
          : (withoutEmptyQueue as CmoMonthReview);
        const updated = await prisma.marketingStrategy.updateMany({
          where: {
            id: version.id,
            monthReview: {
              equals: version.monthReview as Prisma.InputJsonValue,
            },
          },
          data: {
            monthReview: persisted,
          },
        });
        if (updated.count === 0) return "pending";
        try {
          await input.startRewrite(
            cmoRewriteMessage({
              businessName: input.businessName,
              shares: cmoPillarShares(strategy.pillars, before),
              pieces: nextPieces,
              ...(multiChunk
                ? { chunk: { index: nextIndex, total: totalChunks } }
                : {}),
            }),
            nextRunId,
          );
        } catch (error) {
          // Roll back the CAS advance if starting the turn threw before creating
          // the SokoBotTurn row so the next sync retries cleanly instead of wedging.
          await prisma.marketingStrategy
            .updateMany({
              where: {
                id: version.id,
                monthReview: { equals: persisted as Prisma.InputJsonValue },
              },
              data: {
                monthReview: version.monthReview as Prisma.InputJsonValue,
              },
            })
            .catch(() => undefined);
          throw error;
        }
        return "pending";
      }
      // If all queued pieces are now gone (e.g. past/skipped) and no rewrite
      // run ever started, clear the queue and finish Round 1 without Round 2.
      if (!before.rewriteRunId) {
        const { rewriteQueue: _drained, ...withoutQueue } = before;
        await prisma.marketingStrategy
          .updateMany({
            where: {
              id: version.id,
              monthReview: {
                equals: version.monthReview as Prisma.InputJsonValue,
              },
            },
            data: { monthReview: withoutQueue as Prisma.InputJsonValue },
          })
          .catch(() => undefined);
        return "done";
      }
    }
  }
  const clearDrainedQueue = async () => {
    if (!before?.rewriteQueue || before.rewriteQueue.length === 0) return;
    const { rewriteQueue: _drained, ...withoutQueue } = before;
    await prisma.marketingStrategy
      .updateMany({
        where: {
          id: version.id,
          monthReview: {
            equals: version.monthReview as Prisma.InputJsonValue,
          },
        },
        data: { monthReview: withoutQueue as Prisma.InputJsonValue },
      })
      .catch(() => undefined);
  };
  const round = before ? (resuming ? before.round : 2) : 1;
  const faultChecks = cmoChecksPostFaults(
    getSokoBotVersion(input.versionId ?? CMO_SOKO_BOT_VERSION_ID),
  );
  const made = await madePieces(
    version,
    strategy.calendar,
    faultChecks ? { brandName: input.businessName } : undefined,
  );
  if (made.length === 0) {
    await clearDrainedQueue();
    return "done";
  }
  const pendingIds = resuming ? new Set(before!.incomplete) : null;
  const toCheck = pendingIds
    ? made.filter((piece) => pendingIds.has(piece.id))
    : made;
  const argued =
    toCheck.length > 0
      ? await claimProblems(toCheck, strategy.calendar)
      : { flagged: 0, costUsd: 0 };
  const pictureKinds = await cmoPictureKindMix(strategy.calendar);
  const citedIndustryIds = new Set<string>(
    strategy.calendar.flatMap((entry) => entry.sourceIds ?? []),
  );
  const facts =
    toCheck.length > 0
      ? await enrichFactsForVersion(
          version.id,
          input.facts,
          input.projectId,
          citedIndustryIds,
        )
      : input.facts;
  const reviewSitePages = facts ? (rawSitePagesByFacts.get(facts) ?? []) : [];
  const reviewUsesProductContext =
    input.versionId === undefined
      ? cmoUsesEditorialCraft(getSokoBotVersion(CMO_SOKO_BOT_VERSION_ID))
      : cmoUsesEditorialCraft(getSokoBotVersion(input.versionId));
  const productContext =
    reviewUsesProductContext &&
    toCheck.length > 0 &&
    reviewSitePages.length > 0 &&
    input.projectId
      ? await loadCmoProductContextForBatch({
          projectId: input.projectId,
          strategyVersionId: version.id,
          pieces: toCheck,
          sitePages: reviewSitePages,
          maxPages: CMO_PRODUCT_CONTEXT_REVIEW_MAX_PAGES,
          timeoutMs: CMO_PRODUCT_CONTEXT_REVIEW_TIMEOUT_MS,
        }).catch(() => null)
      : null;
  const read =
    toCheck.length > 0
      ? await readCmoMonth({
          pillars: strategy.pillars,
          voice: input.voice,
          facts,
          productContext,
          guardrailOnly: reviewUsesProductContext,
          faultChecks,
          pieces: toCheck,
        })
      : { pieces: {}, writing: {}, costUsd: 0 };
  const mergedPieces = resuming
    ? { ...before!.pieces, ...read.pieces }
    : read.pieces;
  const mergedWriting = resuming
    ? { ...before!.writing, ...read.writing }
    : read.writing;
  const resumeAttempt = resuming ? (before!.resumeAttempts ?? 0) + 1 : 0;
  const rawIncomplete = read.incomplete ?? [];
  const droppedIncomplete =
    resuming &&
    rawIncomplete.length > 0 &&
    resumeAttempt >= CMO_MONTH_REVIEW_MAX_RESUME_ATTEMPTS
      ? rawIncomplete.length
      : 0;
  const remainingIncomplete = droppedIncomplete > 0 ? [] : rawIncomplete;
  // Production runs in the cron or after a response, so its own event.
  createCoreLogger({
    operation: "cmo_month_review",
    marketingStrategy: { id: version.id },
    cmoMonthReview: {
      round,
      made: made.length,
      read: Object.keys(mergedWriting).length,
      offSkill: Object.values(mergedWriting).filter(
        (w) => !w.followsSkill || w.problems.length > 0,
      ).length,
      offVoice: Object.values(mergedWriting).filter((w) => !w.soundsLikeBrand)
        .length,
      arguesAnotherClaim: argued.flagged,
      ...(read.failedBatches ? { failedBatches: read.failedBatches } : {}),
      ...(remainingIncomplete.length > 0
        ? { incomplete: remainingIncomplete.length }
        : {}),
      ...(droppedIncomplete > 0
        ? { incompleteDropped: droppedIncomplete }
        : {}),
      pictureKinds,
      costUsd: read.costUsd + argued.costUsd,
    },
  }).emit();
  const charge = await recordSokoBotCheckUsage({
    sokoBotId: input.sokoBotId,
    key: resuming
      ? `cmo-review:${version.id}:${round}:resume:${resumeAttempt}`
      : `cmo-review:${version.id}:${round}`,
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
    !resuming &&
    Object.keys(mergedPieces).length === 0 &&
    Object.keys(mergedWriting).length === 0
  ) {
    await clearDrainedQueue();
    return "done";
  }
  const review: CmoMonthReview = {
    round,
    checkedAt: now.toISOString(),
    pieces: mergedPieces,
    writing: mergedWriting,
    ...(before?.rewriteRunId ? { rewriteRunId: before.rewriteRunId } : {}),
    ...(before?.rewriteRunIds ? { rewriteRunIds: before.rewriteRunIds } : {}),
    ...(remainingIncomplete.length > 0
      ? { incomplete: remainingIncomplete, resumeAttempts: resumeAttempt }
      : {}),
    pictureKinds,
  };
  // Never close the round or launch the rewrite run(s) while pieces still
  // await Jev grading; resume missing answers on the next sync first.
  const rewrite =
    remainingIncomplete.length > 0 || round === 2
      ? []
      : cmoPiecesToRewrite(strategy, review, now);
  const chunks = cmoRewriteChunks(
    rewrite,
    input.rewriteChunkSize ?? CMO_REWRITE_CHUNK_SIZE,
  );
  const firstChunk = chunks[0] ?? [];
  const multiChunk = chunks.length > 1;
  const runId =
    firstChunk.length > 0
      ? multiChunk
        ? `${input.runIdPrefix}review:${input.ready}:1`
        : `${input.runIdPrefix}review:${input.ready}`
      : null;
  const remainingQueue = multiChunk
    ? chunks.slice(1).map((chunk) => chunk.map((piece) => piece.id))
    : null;
  const persistedReview: CmoMonthReview = {
    ...review,
    ...(runId
      ? {
          rewriteRunId: runId,
          rewriteDispatchedAt: now.toISOString(),
          rewritePendingIds: firstChunk.map((piece) => piece.id),
        }
      : {}),
    ...(multiChunk && runId ? { rewriteRunIds: [runId] } : {}),
    ...(remainingQueue ? { rewriteQueue: remainingQueue } : {}),
  };
  const stored = await prisma.marketingStrategy.updateMany({
    where: {
      id: version.id,
      monthReview: before
        ? { equals: version.monthReview as Prisma.InputJsonValue }
        : { equals: Prisma.DbNull },
    },
    data: {
      monthReview: persistedReview,
    },
  });
  if (stored.count === 0) return "pending";
  if (!runId) return remainingIncomplete.length === 0 ? "done" : "pending";
  try {
    await input.startRewrite(
      cmoRewriteMessage({
        businessName: input.businessName,
        shares: cmoPillarShares(strategy.pillars, review),
        pieces: firstChunk,
        ...(multiChunk ? { chunk: { index: 1, total: chunks.length } } : {}),
      }),
      runId,
    );
  } catch (error) {
    // Keep Jev's paid verdicts and queue all rewrite chunks for retry instead
    // of rolling back to DbNull and re-billing Jev on every sync.
    const queuedFallback: CmoMonthReview = {
      ...review,
      rewriteQueue: chunks.map((chunk) => chunk.map((piece) => piece.id)),
    };
    await prisma.marketingStrategy
      .updateMany({
        where: {
          id: version.id,
          monthReview: { equals: persistedReview as Prisma.InputJsonValue },
        },
        data: {
          monthReview: queuedFallback as Prisma.InputJsonValue,
        },
      })
      .catch(() => undefined);
    throw error;
  }
  return "pending";
}
