import { setTimeout as sleep } from "node:timers/promises";
import {
  type BrandBrain,
  CMO_PICKED_PIECE_WRITING_GUIDE,
  CMO_PIECE_WRITING_GUIDE,
  CMO_PRODUCTION_TURN_PREFIX,
  CMO_SCENE_PIECE_WRITING_GUIDE,
  CMO_SHORTS_WRITING_GUIDE,
  CMO_VARIED_PIECE_WRITING_GUIDE,
  type CmoCalendarEntry,
  cmoCalendarEntrySchema,
  cmoChecksPostFaults,
  cmoGtmChannelTierGuidance,
  cmoGtmChannelTiers,
  cmoRevisedWritingSkills,
  cmoShortsWritingGuide,
  cmoUsesDailySignals,
  cmoUsesEditorialCraft,
  cmoUsesGtmChannelWeighting,
  cmoUsesTrendRadar,
  getSokoBotVersion,
  type MarketingStrategyPlan,
  normalizeCmoChannelKey,
  PICTURE_KINDS,
  type PictureKind,
  REFERENCE_PURPOSES,
  resolveCmoChannelTier,
  SOCIAL_POSTS_PER_BATCH,
  type SokoBotVersion,
  WRITING_SKILLS,
  writingSkillsBrief,
  writingSkillsForChannels,
} from "@sokosumi/soko-bot";
import {
  CMO_WRITTEN_SHORT_VIDEO_FORMATS,
  isCmoShortVideoFormat,
  SHORT_VIDEO_TEXT_FORMATS,
  SOCIAL_POST_FIRST_COMMENT_MAX,
  SOCIAL_POST_TEXT_LIMITS,
  type SocialPostProvider,
  socialPostFirstCommentLimit,
  socialPostProviderLabel,
  socialPostSupportsFirstComment,
  socialPostTextLength,
  socialPostTextLimit,
  TALKING_VIDEO_SCRIPT_MAX_LENGTH,
  TALKING_VIDEO_SCRIPT_MIN_LENGTH,
} from "@sokosumi/utils";
import { generateText, Output } from "ai";
import { z } from "zod";
import {
  AiGatewayBudgetError,
  rethrowAiGatewayFailure,
} from "@/lib/ai-gateway-budget";
import { sokoBotTurnPurpose } from "@/lib/ai-gateway-purpose";
import prisma from "@/lib/db/prisma";
import { EMBEDDING_MODEL } from "@/lib/embeddings";
import { createCoreLogger, emitCoreError, emitCoreWarning } from "@/lib/evlog";
import { failOpen } from "@/lib/fail-open";
import {
  messageSafeErrorFields,
  type SafeErrorFields,
} from "@/lib/safe-error-fields";
import {
  bareBulletOpenerProblem,
  brandNameProblem,
  cutOpeningProblem,
  offPlanPitchProblem,
  socialPostFormattingError,
  stackedCaveatsProblem,
  templateLabelProblem,
  thirdPartyFirstPersonProblem,
  unlinkedCtaProblem,
} from "@/lib/social-post-writing";
import { gatewayCallUsage } from "@/lib/soko-bot/gateway-cost";
import { SOKO_BOT_JEV_MODEL } from "@/lib/soko-bot/jev";
import { modelCallTelemetryFor } from "@/lib/soko-bot/model-call-roles";
import { sokoBotModelRequest } from "@/lib/soko-bot/model-policy";
import {
  type ReasoningEffort,
  reasoningOptions,
} from "@/lib/soko-bot/reasoning-effort";
import {
  RuntimeEventLog,
  runtimeEvent,
  sokoBotToolCallTimeoutMs,
} from "@/lib/soko-bot/turn-loop";
import {
  compactBrandBrainForWriter,
  formatBrandBrainForWriter,
  getBrandBrain,
  parseBrandBrain,
  selectBrandBrainFindingsForChunk,
} from "@/services/brand-brain.service";
import {
  type CmoBrandPicture,
  listCmoBrandPictures,
} from "@/services/cmo-brand-media.service";
import {
  CREATIVE_HARNESS_MODEL_ID,
  CreativeHarnessBudgetError,
  CreativeHarnessRunError,
  creativeHarnessCopyProblems,
} from "@/services/cmo-creative-harness.service";
import {
  findCusoForBot,
  startCmoProduction,
} from "@/services/cmo-cuso.service";
import { readRecentCmoDailyNewsLines } from "@/services/cmo-daily-news.service";
import { groundedFeedCopy } from "@/services/cmo-feed-copy";
import {
  cmoIndustryLine,
  cmoReadsIndustry,
  readCmoIndustry,
} from "@/services/cmo-industry.service";
import {
  cmoIsProductSlot,
  cmoTopicProblem,
  cmoTopicScope,
} from "@/services/cmo-main-topics";
import {
  brandBrainFacts,
  buildCmoHarnessBrand,
  type CmoKindedPiece,
  cmoAllowedKinds,
  cmoMakesVariedMonth,
  cmoNeighbourlyKind,
  cmoPicksPictures,
  cmoPieceIsTalking,
  cmoPieceIsVideo,
  cmoPieceNeedsMedia,
  cmoPieceSlides,
  cmoPieceTakesStyle,
  cmoWritesSceneVisuals,
  cmoWritesShorts,
  isCmoMemePiece,
  isCmoPieceHarnessEligible,
  isCmoShortVideoHarnessEligible,
  isCmoTextPieceHarnessEligible,
  LAYOUT_KINDS,
  sanitizeCmoSceneVisual,
} from "@/services/cmo-media-maker.service";
import {
  classifyCmoVoiceProfile,
  seedTokens,
} from "@/services/cmo-month-slots";
import { runTextPieceHarness } from "@/services/cmo-piece-harness.service";
import {
  cmoDraftProblems,
  samePillar,
} from "@/services/cmo-plan-review.service";
import {
  assignCmoHookOpeners,
  assignCmoPostFormats,
  type CmoHookOpener,
  type CmoPostFormatBlueprint,
  cmoPlainLabelBlueprint,
  formatBlueprintDirective,
  memeLines,
  shortOpeningProblem,
  weeklyCopyProblem,
  weeklyFeedChannel,
  X_SINGLE_POST_GUIDE,
  X_SINGLE_POST_TARGET,
} from "@/services/cmo-post-formats";
import { hasConsentedCmoPresenter } from "@/services/cmo-presenter.service";
import {
  buildHumanizerProductContext,
  formatChunkProductContext,
  loadCmoProductContextForBatch,
} from "@/services/cmo-product-context.service";
import {
  type CmoPiece,
  cmoConnectedChannels,
  cmoMixLedger,
  cmoPieceLine,
  cmoPieceNeedsProductionRun,
  cmoPraiseOnly,
  cmoProofPoints,
  cmoWriterPieces,
  matchesCmoProductionEntryScope,
  readCmoProduction,
} from "@/services/cmo-production.service";
import {
  cmoReadsSitePages,
  cmoWriterSitePages,
  readCmoSitePages,
} from "@/services/cmo-site-pages.service";
import {
  filterRejectedCmoIndustryItems,
  readCmoStoryBankRejectedSourceIds,
} from "@/services/cmo-story-bank.service";
import { parseCmoProductionTurnApprovedAtMs } from "@/services/cmo-strategy.service";
import { buildChannelTrendFormatMap } from "@/services/cmo-trend-packet.service";
import {
  CMO_VISUAL_GROUNDING,
  chooseFeedImage,
  feedImageDirection,
  planFeedImages,
} from "@/services/cmo-visual-mix";
import {
  findStyleReferences,
  infographicSuits,
  referenceLibraryAvailable,
} from "@/services/reference-library.service";
import { getSocialPost } from "@/services/social-posts.service";
import { screenHook } from "@/services/talking-video-scripts.service";
import {
  cmoEditorialContext,
  EDITORIAL_GROUNDING,
} from "../cmo-editorial-context";
import { isCmoUserSitePage } from "../cmo-story-bank-schema";
import {
  type AuthorizedSokoBotRuntime,
  type ExecuteSokoBotToolInput,
  SokoBotRuntimeConflictError,
  SokoBotRuntimeValidationError,
} from "../soko-bot-runtime.service";
import { chargeCheck, loadCmoProductionTurnSnapshot } from "./cmo";
import {
  assignCmoPoints,
  cmoMarksPoints,
  cmoOfferDestination,
  cmoOfferLine,
  cmoOfferLinkProblem,
  cmoOfferPieceIds,
  cmoUnclaimed,
} from "./cmo-month-points";
import {
  CMO_POST_HUMANIZER_MODEL,
  humanizeCmoWrittenPieces,
} from "./cmo-post-humanizer";
import { selfCheckCmoWrittenPieces } from "./cmo-post-self-check";
import { type RuntimeOperations } from "./operations";

/**
 * Core's month writer (cmo-v6): one structured call per chunk of pieces,
 * the chunks at once, every result saved through the same tools Cuso's own
 * saves go through, so each piece passes the same checks and leaves the same
 * receipts. A call must answer within its tool timeout, so it takes at most
 * PIECES_PER_CALL pieces and works to one deadline, cmoMonthWriterBudgetMs():
 * a model call, the saves, the month's checks and the repair each stop in
 * time to answer; what it did not save stays pending for the next call.
 */

/**
 * Three pieces a chunk, up to eight chunks at once (24 pieces per call).
 * A piece takes about 1,700 output tokens, and the gateway answered 3-piece
 * chunks in 10 to 63 s. A 10-piece chunk (about 17,000 tokens) ran past its
 * 75 s limit every time: on 2026-11-25 a 24-piece month wrote nothing, and
 * NMKR's wrote 3 of 20 a call. Keeping calls capped at 24 pieces (down from
 * 30) shrinks gateway burst and post-LLM save tail so paid chunks finish
 * saving well inside the 100 s call deadline.
 */
const PIECES_PER_CALL = 24;
const PIECES_PER_CHUNK = 3;
const STYLE_PREFETCH_CONCURRENCY = 6;
const POST_PREFETCH_CONCURRENCY = 6;
const TEXT_HARNESS_CONCURRENCY = 4;
const TEXT_HARNESS_MIN_BUDGET_MS = 22_000;
const MODEL_TIMEOUT_MS = 75_000;
/**
 * Opt-in strongPostWriter (`openai/gpt-6.2-sol` at `medium`) chunk ceiling.
 * Matches the maximum reachable model window inside `write_month_pieces`'s
 * 115 s tool timeout (`cmoMonthWriterBudgetMs() - SAVE_RESERVE_MS = 85_000`).
 */
const STRONG_MODEL_TIMEOUT_MS = 85_000;
/** A chunk that failed fast is retried once after this pause... */
const RETRY_BACKOFF_MS = 2_000;
/** ...when the deadline still leaves its model call this long. */
const RETRY_MIN_MS = 30_000;
/** What the writer leaves of its tool timeout to answer and log. */
const ANSWER_MARGIN_MS = 15_000;
export function cmoMonthWriterBudgetMs(): number {
  return sokoBotToolCallTimeoutMs("write_month_pieces") - ANSWER_MARGIN_MS;
}
/** A model call ends this long before the deadline, so its pieces still save. */
const SAVE_RESERVE_MS = 15_000;
/** The month's checks read every draft; they start only with this much left. */
const CHECKS_RESERVE_MS = 15_000;
/** A repair round starts only while a chunk call and its saves still fit. */
const REPAIR_START_MS = 45_000;

const VOLUME_CHANNEL_ROLES = new Set(["supporting", "syndicated", "side"]);

/**
 * Resolves the model, reasoning effort, and per-chunk timeout for
 * `write_month_pieces`. Versions with a dedicated `postWriterModel` (e.g.
 * `deepseek/deepseek-v4.1-flash` on `cmo-v32+`) use it across all channels;
 * frozen shipped versions keep `version.model` at `low`; versions opted into
 * `strongPostWriter: true` (with `strongModel`) without `postWriterModel` run
 * primary/unspecified channel chunks on `version.strongModel` at `medium` and
 * route supporting/syndicated volume channels to `version.model` at `low`.
 */
export function cmoWriterModelConfig(
  version: Pick<
    SokoBotVersion,
    "model" | "strongModel" | "profile" | "strongPostWriter" | "postWriterModel"
  >,
  channelRole?: string | null,
): {
  modelId: string;
  reasoningEffort: "low" | "medium";
  chunkTimeoutMs: number;
} {
  if (version.profile === "cmo" && version.postWriterModel) {
    return {
      modelId: version.postWriterModel,
      reasoningEffort: "low",
      chunkTimeoutMs: STRONG_MODEL_TIMEOUT_MS,
    };
  }
  const normalizedRole = channelRole?.trim().toLowerCase() ?? "";
  if (
    version.profile === "cmo" &&
    version.strongPostWriter === true &&
    version.strongModel &&
    !VOLUME_CHANNEL_ROLES.has(normalizedRole)
  ) {
    return {
      modelId: version.strongModel,
      reasoningEffort: "medium",
      chunkTimeoutMs: STRONG_MODEL_TIMEOUT_MS,
    };
  }
  return {
    modelId: version.model,
    reasoningEffort: "low",
    chunkTimeoutMs: MODEL_TIMEOUT_MS,
  };
}

/** How long a model call may take: its own cap, or what the deadline leaves. */
export function cmoWriterModelTimeoutMs(
  deadline: number,
  now: number,
  capMs = MODEL_TIMEOUT_MS,
): number {
  return Math.max(0, Math.min(capMs, deadline - SAVE_RESERVE_MS - now));
}

const writtenPieceSchema = z.object({
  id: z.string(),
  /**
   * Named before the words: NMKR's X posts written without it missed "names
   * one thing only this business has" 8 times in 20, with it twice.
   */
  onlyUs: z.string().nullable(),
  offerDestination: z.number().int().nullable(),
  /**
   * social-media-editor Section 1: reader, strongest verified detail, and
   * tension named before generating candidate hooks (null for videoOf/already drafted).
   */
  ideaTension: z.string().nullable(),
  /**
   * social-media-editor Section 2: compact Hook Tournament of 4-6 distinct
   * candidate hooks scored /12 across angles (strongest honest line opens `draft`).
   */
  hookCandidates: z.array(z.string()).nullable(),
  /**
   * cmo-v38 internal opening-angle selection: 3 genuinely distinct candidate
   * first lines; the sharpest honest line opens `draft`. Nullable, never optional.
   */
  openingAngles: z.array(z.string()).nullable(),
  visual: z.string().nullable(),
  visualFileIds: z.array(z.string()).nullable(),
  slides: z.array(z.string()).nullable(),
  styleLook: z.string().nullable(),
  /** The kind of picture a cmo-v11 picture is drawn as. */
  pictureKind: z.enum(PICTURE_KINDS).nullable(),
  /** What the picture is for: only data and comparison take an infographic (cmo-v8). */
  purpose: z.enum(REFERENCE_PURPOSES).nullable(),
  headline: z.string().nullable(),
  slideHeadlines: z.array(z.string()).nullable(),
  // Bound the lettering when saving so one long line cannot reject a full chunk.
  feedCopy: z
    .object({
      kind: cmoCalendarEntrySchema.shape.feedCopy.unwrap().shape.kind,
      kicker: z.string(),
      takeaway: z.string(),
      items: z.array(z.object({ label: z.string(), text: z.string() })),
    })
    .nullable(),
  draft: z.string().nullable(),
  firstComment: z.string().nullable(),
  script: z.string().nullable(),
  presenter: z.string().nullable(),
  voice: z.string().nullable(),
  /** A talking video's language as a two-letter code. */
  languageCode: z.string().nullable(),
  /**
   * A short video's kind and its words on screen first (cmo-v20 only).
   * Nullable, never optional: strict structured output refuses a schema with
   * a key outside `required`, and every chunk then wrote nothing.
   */
  shortFormat: z.enum(CMO_WRITTEN_SHORT_VIDEO_FORMATS).nullable(),
  hookLine: z.string().nullable(),
});
export const cmoWrittenChunkSchema = z.object({
  pieces: z.array(writtenPieceSchema),
});
type WrittenPiece = z.infer<typeof writtenPieceSchema>;

const MAX_CALENDAR_VOICE_CHARS = 40;

/**
 * Normalizes and clips a talking-video voice label to the 40-character limit
 * enforced by `save_strategy` so verbose model descriptions never reject a save.
 */
export function clipTalkingVoice(
  raw: string | null | undefined,
): string | undefined {
  const clean = raw?.replace(/\s+/g, " ").trim();
  if (!clean) return undefined;
  return clean.length <= MAX_CALENDAR_VOICE_CHARS
    ? clean
    : clean.slice(0, MAX_CALENDAR_VOICE_CHARS).trimEnd();
}

function scriptLanguage(languageCode: string | null | undefined) {
  return languageCode && /^[a-z]{2}$/.test(languageCode)
    ? { languageCode }
    : {};
}

/**
 * A short video's fields from what the writer returned (cmo-v20), or null
 * when it has no kind or no script of a length Core can make. A website
 * tour without a website is told as a story instead.
 */
export function cmoShortOf(
  written: Pick<WrittenPiece, "shortFormat" | "script" | "hookLine"> & {
    languageCode?: string | null;
  },
  website: boolean,
): Pick<
  CmoCalendarEntry,
  "shortFormat" | "script" | "hookLine" | "languageCode"
> | null {
  const script = written.script?.trim() ?? "";
  if (
    !written.shortFormat ||
    script.length < TALKING_VIDEO_SCRIPT_MIN_LENGTH ||
    script.length > TALKING_VIDEO_SCRIPT_MAX_LENGTH
  )
    return null;
  const shortFormat =
    written.shortFormat === "site_tour" && !website
      ? "voiceover"
      : written.shortFormat;
  if (SHORT_VIDEO_TEXT_FORMATS.includes(shortFormat))
    return {
      shortFormat,
      script,
      ...scriptLanguage(written.languageCode),
    };
  const hookLine = screenHook(written.hookLine, script);
  return {
    shortFormat,
    script,
    ...scriptLanguage(written.languageCode),
    ...(hookLine ? { hookLine } : {}),
  };
}

function shortVideoRefusalReason(
  written: Pick<WrittenPiece, "shortFormat" | "script">,
): string {
  const script = written.script?.trim() ?? "";
  if (!written.shortFormat) {
    return `Short video needs shortFormat (${CMO_WRITTEN_SHORT_VIDEO_FORMATS.join(", ")}) and a spoken script (${TALKING_VIDEO_SCRIPT_MIN_LENGTH} to ${TALKING_VIDEO_SCRIPT_MAX_LENGTH} characters).`;
  }
  return `Short video needs a spoken script between ${TALKING_VIDEO_SCRIPT_MIN_LENGTH} and ${TALKING_VIDEO_SCRIPT_MAX_LENGTH} characters (got ${script.length}).`;
}

/** A piece Core could not save, with the reason its check gave. */
export interface CmoRefusedPiece {
  id: string;
  title: string;
  reason: string;
}

/** Pieces in chunks of one network, in date order, so a chunk reads as a run. */
export function cmoWriterChunks(
  pieces: readonly CmoPiece[],
  size = PIECES_PER_CHUNK,
): CmoPiece[][] {
  const byChannel = new Map<string, CmoPiece[]>();
  for (const piece of [...pieces].sort((a, b) =>
    `${a.date}${a.time ?? ""}`.localeCompare(`${b.date}${b.time ?? ""}`),
  ))
    byChannel.set(piece.channel, [
      ...(byChannel.get(piece.channel) ?? []),
      piece,
    ]);
  return [...byChannel.values()].flatMap((list) =>
    Array.from({ length: Math.ceil(list.length / size) }, (_, index) =>
      list.slice(index * size, (index + 1) * size),
    ),
  );
}

export type SinglePassMode = keyof typeof SINGLE_PASS_GUIDES_V38;

const V38_SOCIAL_APPROACHES = new Set([
  "educational",
  "product-led",
  "social-proof",
  "promotional",
]);

export function cmoPrimaryWriterChunks(
  pieces: readonly CmoPiece[],
  version: Pick<
    SokoBotVersion,
    "singlePassSocialPosts" | "editorialSocialV38" | "strongModel"
  >,
  offers: ReadonlyMap<string, string>,
): {
  chunk: CmoPiece[];
  singlePass?: SinglePassMode;
  singlePassModel?: string;
}[] {
  const groups = Map.groupBy(pieces, (piece): SinglePassMode | undefined => {
    if (!version.strongModel || piece.videoOf) return undefined;
    if (piece.angle === "news_share" || piece.angle === "breaking_news") {
      return undefined;
    }
    if (version.editorialSocialV38) {
      if (isCmoShortVideoFormat(piece.channel, piece.format)) return "short";
      if (isCmoMemePiece(piece)) return "meme";
      if (piece.channel === "instagram" && piece.format === "carousel")
        return "carousel";
      if (piece.channel === "instagram" && piece.format === "image")
        return "visual_image";
      if (piece.channel === "facebook" && piece.format === "image")
        return "facebook_image";
      if (
        (piece.channel === "x" || piece.channel === "linkedin") &&
        (piece.format === "post" || piece.format === "image") &&
        V38_SOCIAL_APPROACHES.has(piece.approach ?? "educational")
      ) {
        return "buyer";
      }
      return undefined;
    }
    if (
      !version.singlePassSocialPosts ||
      offers.has(piece.id) ||
      (piece.approach !== "educational" && piece.approach !== "product-led") ||
      piece.angle === "industry_humor"
    )
      return undefined;
    if (isCmoShortVideoFormat(piece.channel, piece.format)) return "short";
    if (piece.channel === "instagram" && piece.format === "carousel")
      return "carousel";
    if (
      (piece.channel === "x" || piece.channel === "linkedin") &&
      (piece.format === "post" || piece.format === "image")
    )
      return "buyer";
    return undefined;
  });
  return [...groups].flatMap(([singlePass, group]) =>
    cmoWriterChunks(group, singlePass ? 2 : PIECES_PER_CHUNK).map((chunk) => ({
      chunk,
      singlePass,
      singlePassModel: singlePass ? version.strongModel : undefined,
    })),
  );
}

function isSocialPostProvider(value: string): value is SocialPostProvider {
  return value in SOCIAL_POST_TEXT_LIMITS;
}

const BRIEF_FIRST_COMMENT = /first\s*comment/i;
const BRIEF_URLS = /https?:\/\/[^\s<>"'()]+/gi;

function urlHost(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/**
 * The source URL a brief asks to carry in the first comment (news shares,
 * named studies), on networks that can post one: the link nearest the
 * instruction in its own sentence, else the last link before it ("Source:
 * <url>. Put this source URL in firstComment."), never the brand's own site.
 * Offers get Core's approved destination instead.
 */
export function cmoBriefFirstCommentUrl(input: {
  provider: string;
  brief: string | null | undefined;
  isOffer: boolean;
  brandWebsiteUrl?: string | null;
}): string | null {
  const provider = input.provider.trim().toLowerCase();
  const instruction = input.brief
    ? BRIEF_FIRST_COMMENT.exec(input.brief)
    : null;
  if (
    input.isOffer ||
    !isSocialPostProvider(provider) ||
    !socialPostSupportsFirstComment(provider) ||
    !input.brief ||
    !instruction
  ) {
    return null;
  }
  const brief = input.brief;
  const urls = [...brief.matchAll(BRIEF_URLS)].map((match) => {
    const url = match[0].replace(/[.,;:!?]+$/, "");
    return { url, start: match.index, end: match.index + url.length };
  });
  let masked = brief;
  for (const { start, end } of urls) {
    masked =
      masked.slice(0, start) + "u".repeat(end - start) + masked.slice(end);
  }
  const boundaries = [...masked.matchAll(/[.!?](?=\s|$)/g)].map(
    (match) => match.index,
  );
  const at = instruction.index;
  const sentenceStart = Math.max(-1, ...boundaries.filter((i) => i < at)) + 1;
  const sentenceEnd = Math.min(
    brief.length,
    ...boundaries.filter((i) => i >= at + instruction[0].length),
  );
  const brandHost = urlHost(input.brandWebsiteUrl);
  const sources = urls.filter(({ url }) => {
    const host = urlHost(url);
    return (
      host !== null &&
      !(brandHost && (host === brandHost || host.endsWith(`.${brandHost}`)))
    );
  });
  const inSentence = sources
    .filter(({ start, end }) => start >= sentenceStart && end <= sentenceEnd)
    .sort((a, b) => Math.abs(a.start - at) - Math.abs(b.start - at));
  return (
    inSentence[0]?.url ??
    sources.filter(({ end }) => end <= sentenceStart).at(-1)?.url ??
    null
  );
}

/**
 * Pure deterministic copy checks run before calling `child("update_social_post")`
 * so internal writer draft issues route straight into the in-writer repair round
 * without recording `FAILED` child tool-call rows.
 */
function cmoWriterDraftPreflightProblems(input: {
  provider: string;
  format: string | null | undefined;
  draft: string;
  headline?: string | null;
  firstComment: string | null;
  /** Source URL the brief asks for in the first comment. */
  requiredFirstCommentUrl?: string | null;
  threadTexts?: readonly string[];
  neverSay?: readonly string[];
  subscriptionType?: string | null;
  offerDestinations?: ReturnType<typeof cmoEditorialContext>["destinations"];
  brandWebsiteUrl?: string | null;
  angle?: string | null;
  /** cmo-v45: the brand's own name, checked for misspellings, and the cut-opening check. */
  faultChecks?: { brandName: string | null };
}): string[] {
  const texts = [input.draft, input.firstComment, ...(input.threadTexts ?? [])];
  const normalizedProvider = input.provider.toLowerCase();
  const problems =
    normalizedProvider === "x"
      ? creativeHarnessCopyProblems(input.neverSay, texts)
      : [];
  if (input.offerDestinations) {
    const offerMissing = cmoOfferLinkProblem(input.provider, {
      draft: input.draft,
      firstComment:
        normalizedProvider === "x"
          ? cmoOfferDestination(
              normalizedProvider,
              null,
              input.offerDestinations,
              input.firstComment,
            )
          : input.firstComment,
    });
    if (offerMissing) problems.push(offerMissing);
  }
  if (isSocialPostProvider(normalizedProvider)) {
    const textLimit = socialPostTextLimit(
      normalizedProvider,
      input.subscriptionType,
    );
    const length = socialPostTextLength(normalizedProvider, input.draft);
    if (
      normalizedProvider === "x" &&
      !input.threadTexts?.length &&
      length > X_SINGLE_POST_TARGET
    ) {
      const cap = SOCIAL_POST_TEXT_LIMITS.x;
      const cut = length - X_SINGLE_POST_TARGET;
      const excess =
        length > cap
          ? `${length - cap} weighted character${length - cap === 1 ? "" : "s"} over the standard limit`
          : "keep the link reserve";
      problems.push(
        `X single post: ${length}/${cap} weighted characters (${excess}). Standard X allows at most ${cap} characters. To hit ${X_SINGLE_POST_TARGET}, cut at least ${cut} weighted character${cut === 1 ? "" : "s"} without dropping the concrete fact. Remove filler and keep URLs in the reply.`,
      );
    } else if (length > textLimit) {
      problems.push(
        `Text must be at most ${textLimit.toLocaleString("en-US")} characters for ${socialPostProviderLabel(normalizedProvider)}`,
      );
    }
    if (input.firstComment) {
      const firstCommentLimit = socialPostFirstCommentLimit(
        normalizedProvider,
        input.subscriptionType,
      );
      const firstCommentCap =
        firstCommentLimit ?? SOCIAL_POST_FIRST_COMMENT_MAX;
      if (
        socialPostTextLength(normalizedProvider, input.firstComment) >
        firstCommentCap
      ) {
        problems.push(
          firstCommentLimit === null
            ? `First comment must be at most ${firstCommentCap.toLocaleString("en-US")} characters`
            : `First comment must be at most ${firstCommentCap.toLocaleString("en-US")} characters for ${normalizedProvider}`,
        );
      }
    }
    if (
      normalizedProvider === "x" &&
      (input.format === "reply" || input.format === "thread") &&
      !input.firstComment?.trim() &&
      !(input.threadTexts && input.threadTexts.length > 0)
    ) {
      problems.push(
        "this X reply/thread post needs a non-empty firstComment carrying the follow-up point or link",
      );
    }
    if (
      input.requiredFirstCommentUrl &&
      !input.firstComment?.includes(input.requiredFirstCommentUrl)
    ) {
      problems.push(
        `The brief asks for the source link in the first comment: set firstComment to ${input.requiredFirstCommentUrl}`,
      );
    }
    const formatting = socialPostFormattingError(normalizedProvider, {
      texts,
      body: input.draft,
      firstComment: input.firstComment,
      format: input.format,
    });
    if (formatting) problems.push(formatting);
  }
  const unlinkedCta = unlinkedCtaProblem({
    text: input.draft,
    firstComment: input.firstComment,
    hasOfferLink: Boolean(input.offerDestinations?.length),
  });
  if (unlinkedCta) problems.push(`Rewrite the post: ${unlinkedCta}.`);
  const caveats = stackedCaveatsProblem(input.draft);
  if (caveats) problems.push(`Rewrite the post: it ${caveats}.`);
  const bareBullets = bareBulletOpenerProblem(input.draft);
  if (bareBullets) problems.push(`Rewrite the post: it ${bareBullets}.`);
  const thirdPartyOur = thirdPartyFirstPersonProblem({
    text: input.draft,
    headline: input.headline,
    firstComment: input.firstComment,
    brandWebsiteUrl: input.brandWebsiteUrl,
    angle: input.angle,
  });
  if (thirdPartyOur) problems.push(`Rewrite the post: it ${thirdPartyOur}.`);
  if (input.faultChecks) {
    const misspelled = texts
      .map((text) => brandNameProblem(text ?? "", input.faultChecks!.brandName))
      .find(Boolean);
    if (misspelled) problems.push(`Rewrite the post: it ${misspelled}.`);
    const cut = isSocialPostProvider(normalizedProvider)
      ? cutOpeningProblem(normalizedProvider, input.draft, input.format)
      : null;
    if (cut) problems.push(`Rewrite the post: ${cut}.`);
    const label = texts
      .map((text) => templateLabelProblem(text ?? ""))
      .find(Boolean);
    if (label) problems.push(`Rewrite the post: it ${label}.`);
  }
  return problems;
}

/**
 * The brief every chunk shares, word for word, so the provider reads it
 * from its prompt cache after the first call: how pieces are written, the
 * writing skills of the month's networks, the brand, the strategy and every
 * title of the month.
 */
export function cmoWriterSystem(input: {
  singlePass?: SinglePassMode;
  /** cmo-v38: voice-first Brand Brain, editorial social archetypes, expanded single-pass. */
  editorialSocialV38?: boolean;
  /** Verbatim brand voice lines extracted from site pages to supplement voice.examples. */
  siteSignatureLines?: readonly string[];
  businessName: string;
  strategy: MarketingStrategyPlan;
  brain: BrandBrain | null;
  proof: readonly string[];
  editorial?: ReturnType<typeof cmoEditorialContext>;
  brandPictures: readonly CmoBrandPicture[];
  styles: boolean;
  /** cmo-v8: varied picture kinds, a claim per piece, LinkedIn openings. */
  varied?: boolean;
  /** cmo-v9: a styled picture's visual is a scene alone. */
  scenes?: boolean;
  /** cmo-v11: pictures borrow a print's layout, in a varied picture kind. */
  picked?: boolean;
  /** cmo-v20: each chunk reads its own network's writing skill instead. */
  chunkSkills?: boolean;
  /** cmo-v20: short videos are cut from a script; whether the brand has a site. */
  shorts?: { website: boolean };
  /** The turn version's skills so cmo-v23+ receives revised shorts & writing guides. */
  versionSkills?: readonly string[];
  /** cmo-v20: the site's pages, one line each with its screenshot. */
  sitePages?: readonly string[];
  /** cmo-v21: the industry research, one line each with its source. */
  industry?: readonly string[];
  /** Opt-in GTM-aware channel weighting: inject business model + channel tiers. */
  gtmChannelWeighting?: boolean;
  /** Whether the Project has a consented owner selfie to front talking videos. */
  ownerPresenter?: boolean;
  /** Current batch entry ids so the compact calendar overview prioritizes them. */
  batchIds?: ReadonlySet<string>;
}): string {
  const { strategy } = input;
  const live = strategy.calendar.filter((entry) => entry.status !== "skipped");
  const overviewEntries = selectSystemCalendarOverview(live, input.batchIds);
  const shortsGuide = input.versionSkills
    ? cmoShortsWritingGuide(input.versionSkills)
    : CMO_SHORTS_WRITING_GUIDE;
  const revisedSkills = input.versionSkills
    ? cmoRevisedWritingSkills(input.versionSkills, WRITING_SKILLS)
    : undefined;
  const gtmSystemSection = (() => {
    if (input.gtmChannelWeighting !== true) return "";
    const model = input.brain?.gtmModel ?? null;
    const channelTiers = (strategy.channels ?? [])
      .map((channel) => {
        const tier = resolveCmoChannelTier({
          role: channel.role,
          channel: channel.channel,
          gtmModel: model,
        });
        return tier ? `${channel.channel}: ${tier}` : null;
      })
      .filter((line): line is string => line !== null);
    if (!model && channelTiers.length === 0) return "";
    const lines = ["Channel weighting and buyer focus:"];
    if (model) {
      const info = cmoGtmChannelTiers(model);
      lines.push(
        `- Business model: ${model} (${info.label}). ${info.writerGuidance}`,
      );
    }
    if (channelTiers.length > 0) {
      lines.push(`- Channel tiers: ${channelTiers.join("; ")}.`);
    }
    return lines.join("\n");
  })();
  const isEditorial =
    cmoUsesEditorialCraft(input.versionSkills) ||
    cmoUsesDailySignals(input.versionSkills);
  const isV38 = input.editorialSocialV38 === true;
  const v38BrandBrainBlock = isV38
    ? formatBrandBrainForWriter(input.businessName, input.brain, {
        approvedProofPoints: new Set(input.proof),
        siteSignatureLines: input.siteSignatureLines,
      })
    : "";
  const activeSinglePassGuide = input.singlePass
    ? isV38
      ? SINGLE_PASS_GUIDES_V38[input.singlePass]
      : (SINGLE_PASS_GUIDES[
          input.singlePass as keyof typeof SINGLE_PASS_GUIDES
        ] ?? BUYER_DECISION_GUIDE)
    : CMO_HUMAN_POST_CRAFT_GUIDE;
  const sitePageLines =
    input.sitePages && input.sitePages.length > 0
      ? isV38
        ? compactSystemSitePageLines(
            prioritizeWriterSitePages(input.sitePages),
            MAX_SYSTEM_SITE_PAGES_CHARS_V38,
          )
        : isEditorial
          ? compactSystemSitePageLines(
              input.sitePages,
              MAX_SYSTEM_SITE_PAGES_CHARS,
            )
          : input.sitePages
      : [];
  const needsFeedLettering =
    input.picked && input.singlePass !== "short" && input.singlePass !== "meme";
  const needsShortsGuide =
    Boolean(input.shorts) &&
    (!input.singlePass || input.singlePass === "short");
  return [
    `You are Cuso, the CMO of ${input.businessName}. You write pieces of its approved month. Core checks and saves each piece you return, makes its picture or video and schedules it.`,
    v38BrandBrainBlock,
    `Always write in ${input.businessName}'s own first-person voice ("we"/"our" or the founder's "I", matching Brand Brain and contentLanguage) strictly for the brand's own product, work, and internal facts. NEVER attach "we" or "our" to third-party studies, publisher research, or external metrics (attribute those to the named source or publisher instead). Never write in third-person brand self-citation. Never include prompt meta-labels (such as "Hook:", "CTA:", "Caption:", or "Slide 1:"). Avoid em dashes, calendar boilerplate and narrating homepage button clicks. Name only the steps and results a customer's source actually documents.`,
    EDITORIAL_GROUNDING,
    CMO_VISUAL_GROUNDING,
    needsFeedLettering ? FEED_LETTERING : "Leave feedCopy null.",
    input.editorial
      ? JSON.stringify({
          ...input.editorial,
          destinations: input.editorial.destinations.map((d, index) => ({
            offerDestination: index + 1,
            ...d,
          })),
        })
      : "",
    "Choose offerDestination only for offer pieces with a comment link. Otherwise set it to null. Keep news sources separate.",
    activeSinglePassGuide,
    isEditorial
      ? ""
      : "Product and ecosystem accuracy: Only connect a product feature to platforms, networks, or ecosystems the Brand Brain confirms the business supports. If an industry research item cites a different platform or ecosystem, frame it strictly as an outside contrast or skip it; never imply our product runs on an unsupported platform.",
    isEditorial
      ? ""
      : "Customer-story grounding: When writing about a named customer or case study from a source document, state only the workflow steps, problems, results, and quotes explicitly described in that source. Never extrapolate general product mechanics, features, or outcomes onto a named customer's story.",
    input.picked && isEditorial
      ? CMO_COMPACT_OUTPUT_GUIDE
      : input.picked
        ? CMO_PICKED_PIECE_WRITING_GUIDE
        : input.scenes
          ? CMO_SCENE_PIECE_WRITING_GUIDE
          : input.varied
            ? CMO_VARIED_PIECE_WRITING_GUIDE
            : CMO_PIECE_WRITING_GUIDE,
    input.styles && input.picked
      ? "Templates borrow an old print's layout and use the brand's own look. Give every picture a styleLook (the composition), a pictureKind, and a headline or slideHeadlines. Keep photographic scenes natural. Vary the setting, subject and camera distance across the month, even when several posts share a topic. Leave pictureKind null for any other piece."
      : input.styles
        ? "Pictures here take an old print's style: give every piece with a picture a styleLook, and a headline or slideHeadlines."
        : input.picked
          ? "Leave styleLook null. For assigned feed pictures supply a short headline, or a standalone slideHeadline per slide, each at most 60 characters."
          : "Pictures here are made from the brand's own pictures: leave styleLook, headline and slideHeadlines null.",
    needsShortsGuide && input.shorts
      ? `${shortsGuide}${input.shorts.website ? "" : "\nThis brand has no website: never site_tour."}`
      : "Leave shortFormat and hookLine null.",
    input.ownerPresenter
      ? 'Talking-video presenter: the owner uploaded a consented selfie (ownerPresenter is true). Always set presenter to "owner" on talking videos and choose a stock voice that fits.'
      : "",
    input.chunkSkills
      ? ""
      : writingSkillsBrief(
          live.map((entry) => entry.channel),
          revisedSkills,
        ),
    isV38 ? "" : "Brand Brain:",
    isV38
      ? ""
      : JSON.stringify(
          compactBrandBrainForWriter(input.brain, undefined, {
            approvedProofPoints: new Set(input.proof),
          }),
        ),
    input.proof.length > 0
      ? [
          "Approved proof from the Brand Brain. Preserve scope, names and numbers (customers, results, reviews; each in at most two pieces of the month). A piece built on one of them is better than advice any business could give:",
          ...input.proof.map((point) => `- ${point}`),
        ].join("\n")
      : "",
    "Brand pictures (fileId: source type and subject):",
    ...input.brandPictures.map((picture) =>
      input.shorts && picture.kind
        ? `- ${picture.fileId}: [${picture.kind}] ${picture.alt}`
        : `- ${picture.fileId}: ${picture.kind ?? "reference"} · ${picture.alt}`,
    ),
    sitePageLines.length > 0
      ? [
          "The site's pages (path: what it says; shot is private source material). Take offers, prices and facts from these, never guess them:",
          ...sitePageLines.map((line) => `- ${line}`),
        ].join("\n")
      : "",
    input.industry && input.industry.length > 0
      ? [
          "Background domain context (id · kind · date · summary, with source). Use it privately to understand the buyer. For a news reaction or named study, identify the source naturally and include its exact URL in firstComment on X, LinkedIn or Facebook. Leave internal sourcing notes out of the post:",
          ...input.industry.map((line) => `- ${line}`),
        ].join("\n")
      : "",
    "Strategy:",
    JSON.stringify({
      focus: input.singlePass ? strategy.focus : undefined,
      summary: strategy.summary,
      idea: strategy.idea,
      offer: strategy.offer,
      pillars: strategy.pillars,
      campaigns: strategy.campaigns,
      contentLanguage: strategy.contentLanguage,
    }),
    gtmSystemSection,
    `The mix, as planned: ${cmoMixLedger(strategy)}. Each piece keeps its approach.`,
    `Recent and upcoming planned angles (${overviewEntries.length} of ${live.length} pieces, so no two say the same thing):`,
    ...overviewEntries.map(
      (entry) =>
        `- ${entry.date} ${entry.channel}/${entry.format} · ${entry.pillar ?? ""} · ${entry.title}${entry.claim ? ` · claim: ${entry.claim}` : ""}`,
    ),
  ]
    .filter((line) => line !== "")
    .join("\n\n");
}

/**
 * Each chunk's share of the Brand Brain's named proof. Chunks are written at
 * once and cannot see each other, so given all of it every chunk named the
 * same two customers, and Core refused the repeats as one message.
 */
export function cmoChunkProof(
  proof: readonly string[],
  chunk: number,
  chunks: number,
): string[] {
  if (proof.length === 0 || chunks <= 0) return [];
  const mine = proof.filter((_, index) => index % chunks === chunk);
  return mine.length > 0 ? mine : [proof[chunk % proof.length]!];
}

const MAX_SYSTEM_SITE_PAGES_CHARS = 6_000;
const MAX_SYSTEM_SITE_PAGES_CHARS_V38 = 7_500;
const MAX_SYSTEM_INDUSTRY_ITEMS = 30;
const SITE_PAGE_FACTS_SEGMENT_RE = /\s+Facts:\s.*?(?=\s+\(shot\s+[^)]+\)$|$)/;
const V38_PRIORITY_SITE_PATH_RE =
  /^\/(?:customers|case-studies|pricing|features|products|collections)(?:\/|:|\s|$)/i;

/**
 * Places high-value proof, pricing, and product paths ahead of general pages
 * while preserving homepage (`/`) first and relative order within each tier.
 */
export function prioritizeWriterSitePages(lines: readonly string[]): string[] {
  const rank = (line: string): number => {
    const path = line.split(":")[0]?.trim() ?? "";
    if (path === "/" || path === "") return 0;
    if (V38_PRIORITY_SITE_PATH_RE.test(path)) return 1;
    return 2;
  };
  return lines
    .map((line, index) => ({ line, index, tier: rank(line) }))
    .sort((a, b) => a.tier - b.tier || a.index - b.index)
    .map((item) => item.line);
}

/**
 * Reserves paths and screenshot IDs in page order until the next label would
 * exceed `maxChars`. Uses the remaining space for summaries first, then facts,
 * keeping each addition whole and counting list markers and separators.
 */
export function compactSystemSitePageLines(
  lines: readonly string[],
  maxChars = MAX_SYSTEM_SITE_PAGES_CHARS,
): string[] {
  const summaries = lines.map((line) =>
    line.replace(SITE_PAGE_FACTS_SEGMENT_RE, ""),
  );
  const result: string[] = [];
  let remaining = maxChars;
  // Reserve paths and screenshot IDs before spending the budget on summaries or facts.
  for (const summary of summaries) {
    const label = summary.replace(/: .*?(?= \(shot [^)]+\)$|$)/s, "");
    const cost = label.length + (result.length ? 4 : 2);
    if (cost > remaining) break;
    result.push(label);
    remaining -= cost;
  }
  for (const candidates of [summaries, lines]) {
    for (let index = 0; index < result.length; index++) {
      const extra = candidates[index]!.length - result[index]!.length;
      if (extra > remaining) continue;
      result[index] = candidates[index]!;
      remaining -= extra;
    }
  }
  return result;
}

/**
 * Selects up to `maxItems` industry research items while always preserving any
 * item explicitly cited in the current batch's `sourceIds` (even beyond index 30).
 */
export function selectWriterIndustryItems<T extends { id: string }>(
  items: readonly T[],
  batch: readonly Pick<CmoPiece, "sourceIds">[],
  maxItems = MAX_SYSTEM_INDUSTRY_ITEMS,
): T[] {
  const cited = new Set<string>();
  for (const piece of batch) {
    for (const id of piece.sourceIds ?? []) {
      if (id) cited.add(id);
    }
  }
  const kept: T[] = [];
  const seen = new Set<string>();
  for (const item of items.slice(0, maxItems)) {
    kept.push(item);
    seen.add(item.id);
  }
  for (const item of items) {
    if (cited.has(item.id) && !seen.has(item.id)) {
      kept.push(item);
      seen.add(item.id);
    }
  }
  return kept;
}

/** cmo-v20: what a chunk adds to its lines, beyond cmo-v6's. */
export interface ChunkExtras {
  singlePass?: SinglePassMode;
  writesShorts?: boolean;
  /** cmo-v38: enables clean v38 short/visual chunk rules and media-locked caption repairs. */
  editorialSocialV38?: boolean;
  /** Piece ids undergoing caption-only repair where media/script fields must stay null. */
  captionOnlyIds?: ReadonlySet<string>;
  /** The chunk's network's writing skill, for that network alone. */
  skill?: string;
  /** Opt-in GTM buyer archetype and channel-tier focus for this chunk's network. */
  gtmGuidance?: string;
  /** Opt-in Trend Radar rising formats and breakout structures for this chunk's network. */
  trendGuidance?: string;
  /** Bounded crawled site-page excerpts for the 1-2 pages this chunk covers. */
  productContext?: string;
  /** Bounded topic-matched deeper Brand Brain findings for this chunk. */
  brandBrainContext?: string;
  /** Assigned brand-agnostic format blueprint directives per piece in this chunk. */
  formatDirectives?: readonly string[];
  /** Each offer piece's line: its action and where its link goes. */
  offers?: ReadonlyMap<string, string>;
}

function slotFocus(piece: CmoPiece): string {
  const anchor =
    piece.claim?.trim() ||
    piece.story?.trim() ||
    piece.brief?.trim() ||
    piece.title;
  const topic = piece.topic?.trim();
  return [
    piece.pillar ? `Assigned pillar: "${piece.pillar}".` : "",
    cmoIsProductSlot(piece)
      ? "Product post: about the business's own product or offer, named in the copy."
      : topic
        ? `Main topic: "${topic}", named in the copy.`
        : "",
    `Proof anchor: ${anchor}`,
    piece.angle ? `Angle: ${piece.angle}` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function sharedPillarWords(
  strategy: MarketingStrategyPlan,
  businessName: string,
): Set<string> {
  const shared = seedTokens(businessName);
  const firstPillar = new Map<string, string>();
  const record = (pillar: string, text: string) => {
    for (const token of seedTokens(text)) {
      const first = firstPillar.get(token);
      if (first && !samePillar(first, pillar)) shared.add(token);
      else firstPillar.set(token, pillar);
    }
  };
  for (const { name } of strategy.pillars) record(name, name);
  for (const entry of strategy.calendar) {
    if (entry.pillar && entry.claim && entry.status !== "skipped")
      record(entry.pillar, entry.claim);
  }
  return shared;
}

// Prefer concrete evidence of a swap over rejecting paraphrases. Jev
// still judges whether the post makes the promised point in other words.
function pillarDrift(
  piece: CmoPiece,
  copy: string,
  strategy: MarketingStrategyPlan,
  shared: ReadonlySet<string>,
): string | null {
  const pillar = piece.pillar;
  if (!pillar || strategy.pillars.length < 2) return null;
  const words = seedTokens(copy);
  const distinct = words.difference(shared);
  const assigned = seedTokens(
    [piece.pillar, piece.claim, piece.title, piece.brief, piece.story].join(
      " ",
    ),
  );
  if (!distinct.isDisjointFrom(assigned)) return null;
  const other =
    strategy.pillars.find(({ name }) => {
      const tokens = seedTokens(name);
      return (
        tokens.size >= 2 &&
        !tokens.isDisjointFrom(distinct) &&
        tokens.isSubsetOf(words)
      );
    })?.name ??
    strategy.calendar.find((entry) => {
      if (
        !entry.pillar ||
        samePillar(entry.pillar, pillar) ||
        entry.status === "skipped" ||
        !entry.claim
      )
        return false;
      return seedTokens(entry.claim).intersection(distinct).size >= 2;
    })?.pillar;
  return other
    ? `This reads as "${other}", off pillar. ${slotFocus(piece)} Rewrite the hook and body around this slot's proof.`
    : null;
}

export function cmoChunkPrompt(
  chunk: readonly CmoPiece[],
  failedMedia: ReadonlySet<string>,
  refused: ReadonlyMap<string, { draft: string | null; reason: string }>,
  lead: readonly string[],
  said: readonly string[],
  extras: ChunkExtras = {},
): string {
  return [
    extras.skill ?? "",
    chunk.some((piece) => piece.channel.toLowerCase() === "x")
      ? X_SINGLE_POST_GUIDE
      : "",
    "Across networks this week, each post needs a different claim and different proof. Name one verified detail the reader can see or check. A new format or reworded hook does not count. Never invent proof.",
    chunk.some(isCmoMemePiece)
      ? "For every industry_humor image supply draft as two short lines, at most 135 characters combined. Line one shows a real buyer frustration from the brief or Brand Brain. Line two delivers the surprising request or consequence. Use the buyer's actual vocabulary. A title, file name or scene alone is not a joke."
      : "",
    chunk.some(
      (piece) =>
        !piece.videoOf && (cmoPieceIsVideo(piece) || cmoPieceIsTalking(piece)),
    )
      ? "For each original video, open on a specific buyer problem in six words or fewer. Pair each sentence or slideshow line with one visible detail. Give every spoken script its two-letter languageCode."
      : "",
    chunk.some((piece) => !piece.videoOf && cmoPieceIsTalking(piece))
      ? "A talking video opens on the presenter. Write a concrete action for the next sentence that one brief cutaway could show."
      : "",
    chunk.some(
      (piece) =>
        !piece.videoOf && cmoPieceIsVideo(piece) && !cmoPieceIsTalking(piece),
    )
      ? [
          "The spoken opening and hookLine work as a pair. One names a specific buyer mistake, the other shows the immediate stake in the same choice. Give hookLine two to five crisp words. Preserve the approved title’s meaning. Never echo the spoken sentence or make a second promise.",
          "Prefer voiceover for a decision or explanation. Aim for 40 to 60 spoken words. Write in conversational beats the viewer can see every two or three seconds. For digital products use actual actions, terms and results. Never invent physical props, stock scenes or poetic metaphors to illustrate an idea.",
          "For voiceover set visual to null. Core animates the spoken proof. For other shorts describe the literal opening in visual. Use site_tour only for a real top-to-bottom homepage walkthrough, without clicks or page changes. Omit hookLine for slideshows.",
          "Set visualFileIds to [] unless a real [photo] or [section] directly shows a specific detail the voice names or a slideshow line describes. Choose up to three matching IDs in story order. Skip whole [page] shots, decorative images and generic screens.",
        ].join("\n")
      : "",
    extras.singlePass === "short"
      ? extras.editorialSocialV38
        ? [
            "For each voiced short, write natural spoken prose (40 to 60 words) with zero listicle rhythm or numbered countdowns. Use shortFormat voiceover or slideshow only; never use site_tour or top_three.",
            "Open in the first six words on the concrete buyer mistake, cost, or visible moment in the brand's own voice. Keep hookLine muted (2 to 5 plain words adding a stake or context the voice leaves out, never shouting or repeating sentence 1).",
            "For voiceover set visual to null because Core animates the spoken proof; for slideshow describe one concrete real-world opening scene with zero art-direction or medium labels. In visualFileIds, pick up to three matching [photo] or [section] IDs in story order (never whole [page] shots), or [] if none fit. Retain required legal, regulatory, and eligibility conditions verbatim.",
          ].join("\n")
        : [
            "Find the awkward moment the buyer in strategy.focus wants to avoid. Put them there in the first six spoken words. Show what just went wrong, then finish the thought in the same breath. Make us feel the cost. Skip generic advice, product definitions and slogans. Let the opening title supply the missing context.",
            "For voiceover follow one buyer through that moment. Write like a teammate talking directly to them. Vary sentence length. Give them the exact words to use, a verified calculation with its units, or one concrete choice and when each option fits. Preserve every condition and explicit exclusion. If a number is hypothetical, say so. Close on the hassle they just avoided or what to do next.",
            "Read it aloud. Cut every line that repeats a point. Demonstrate one verified mechanism only where it changes the decision. A feature from a different part of the buyer journey is a distraction even if it is true. Keep the buyer as the subject.",
          ].join("\n")
      : "",
    extras.gtmGuidance ?? "",
    extras.trendGuidance ?? "",
    extras.productContext ?? "",
    extras.brandBrainContext
      ? [
          "Relevant Brand Brain details for this batch's topics (use concrete product, workflow, technical, customer, or founder specifics from here when relevant; never invent details not listed):",
          extras.brandBrainContext,
        ].join("\n")
      : "",
    extras.formatDirectives && extras.formatDirectives.length > 0
      ? [
          "Assigned format blueprints for this chunk (honor each piece's exact length tier, visual shape, ending rule, and approach purity so consecutive posts feel genuinely varied):",
          ...extras.formatDirectives,
        ].join("\n")
      : "",
    lead.length > 0
      ? [
          "Use this proof only where it supports the assigned pillar and anchor. Never switch a piece to fit a customer or result:",
          ...lead.map((point) => `- ${point}`),
        ].join("\n")
      : "",
    said.length > 0
      ? [
          "Already written this month, by their first lines: give these pieces other openings and other messages.",
          ...said.map((line) => `- ${line}`),
        ].join("\n")
      : "",
    "For each id, make the assigned pillar the point of the hook and body. Keep a concrete detail from its proof anchor. Treat the brief as direction, verify facts against the sources and never borrow a different slot's topic. Check the final copy against its pillar before returning it.",
    `Write these ${chunk.length} pieces now and return each by its id:`,
    ...chunk.map((piece) => {
      const again = refused.get(piece.id);
      const captionOnly = extras.captionOnlyIds?.has(piece.id) === true;
      const copyFields =
        extras.offers?.has(piece.id) && piece.channel === "x"
          ? "draft and offerDestination"
          : "draft";
      return [
        cmoPieceLine(
          piece,
          failedMedia.has(piece.id),
          extras.writesShorts ?? extras.singlePass === "short",
        ),
        slotFocus(piece),
        extras.offers?.get(piece.id) ?? "",
        piece.draft?.trim() && !again ? `(its words: ${piece.draft})` : "",
        again
          ? `(Core refused your last version: ${again.reason} Write it again so it passes.${captionOnly ? ` Media, visual, slides, headline, slideHeadlines, script, shortFormat, and hookLine are already locked: return null for them and revise ONLY ${copyFields}.` : ""}${again.draft ? ` Last version: ${again.draft}` : ""})`
          : "",
      ]
        .filter(Boolean)
        .join(" ");
    }),
  ]
    .filter((line) => line !== "")
    .join("\n");
}

/**
 * Compact per-channel rules for `cmo-v32+` chunks: keeps only the target
 * network's specific checklist rules and skips redundant global foundation
 * skills (`brand-voice`, `post-formatting`, `hooks-and-endings`) already
 * carried by the writer guide. When `formats` are supplied, format-scoped
 * rules (such as X `reply` or LinkedIn `images` swipe rules) are included
 * only when the chunk actually contains that format.
 */
const GLOBAL_REDUNDANT_SKILL_IDS = new Set([
  "brand-voice",
  "post-formatting",
  "hooks-and-endings",
]);

export function cmoCompactChannelSkill(
  channel: string,
  revised: readonly (typeof WRITING_SKILLS)[number][] = [],
  formats?: readonly string[],
): string {
  const formatSet =
    formats && formats.length > 0
      ? new Set(formats.map((format) => format.trim().toLowerCase()))
      : null;
  const skills = writingSkillsForChannels([channel])
    .filter((skill) => !GLOBAL_REDUNDANT_SKILL_IDS.has(skill.id))
    .map((skill) => revised.find((other) => other.id === skill.id) ?? skill);
  if (skills.length === 0) return "";
  return skills
    .map((skill) => {
      const items = formatSet
        ? skill.checklist.filter(
            (item) =>
              !item.formats ||
              item.formats.length === 0 ||
              item.formats.some((fmt) => formatSet.has(fmt.toLowerCase())),
          )
        : skill.checklist;
      if (items.length === 0) return "";
      const rules = items.map((item) => `- ${item.rule}`).join("\n");
      return `Channel rules (${skill.id}):\n${rules}`;
    })
    .filter(Boolean)
    .join("\n\n");
}

const FEED_LETTERING = [
  "Write all lettering in sentence case in the post's language. Keep proper names and acronyms intact. For each feed image, including a photograph, supply feedCopy alongside the headline. Use a specific topic as kicker (up to 32 characters) and one practical consequence as takeaway (up to 104 characters). Each should add something to the headline. Leave feedCopy null for video, text-only posts and memes.",
  "Choose the strongest shape supported by the actual caption. For stat, copy the exact value from the draft into the first item label and explain its scope in text. Add up to two breakdown items when given. For comparison, give two named choices and their respective outcomes. For steps, give two or three actions, each with a short verb label and a concrete instruction. Otherwise use insight with items []. Keep labels within 24 characters and text within 76. Never invent figures, quotes or claims.",
  "For a carousel, pair each slideHeadlines title with a different supporting sentence in slides at the same index. Give one reason, action or example in at most 90 characters. These words print on the slide, so omit artwork instructions.",
].join("\n");

/**
 * Compact schema & media-field instructions for `cmo-v32+` so voice/hook/craft
 * rules are not repeated across multiple overlapping blocks.
 */
const CMO_COMPACT_OUTPUT_GUIDE = [
  "Output fields & media:",
  "- Return every piece in the brief by id. If the brief says copy already exists, return draft: null.",
  "- onlyUs: on product-led, social-proof, and promotional pieces, name the concrete verified product, plan, feature, price, or customer fact anchoring the post. Set onlyUs: null on pure educational pieces.",
  "- Keep URLs out of draft. Only include a CTA when marked `offer piece:`. For an offer link in a reply or comment, select offerDestination and leave firstComment null. Core inserts the approved URL. When sharing or reacting to verified news or a study, assume the reader has NOT seen the story yet: explain plainly who announced, launched, or changed what in the first 1-2 lines (crisp NEWS: or BREAKING: leads are encouraged on news_share/breaking_news slots for non-formal voices) before giving your takeaway, and put the verified source URL in firstComment on X/LinkedIn/Facebook.",
  "- visual & visualFileIds: for pictures, describe one sharp focal scene in 1-3 sentences (no collages, no stock cliches, no real named people unless ownerPresenter, and zero art-style or medium labels). On `industry_humor` or `entertainment` posts with a picture, describe one clear comedic focal scene or two-panel situation contrast without blurry stock meme templates. Carousels get `slides` (one concise line per slide matching the hook's count). Use `visualFileIds` (1-3 Brand picture fileIds) for relevant brand photo references, captured sections in shorts, or one matching page or section for a single card with a short headline; empty list otherwise.",
  "- styleLook, pictureKind, purpose, headline/slideHeadlines: where styled pictures are enabled, set styleLook (subject + composition), pictureKind (flat illustration, bold graphic, photographic scene, isometric illustration), purpose (story, people, product, data, comparison, how-to, quote), and headline/slideHeadlines (at most 6 words; never render unverified numbers and never print internal strategy pillar names as image headlines).",
  "- talking video & videoOf: talking videos get no visual; write a natural spoken script (150-400 chars, founder rhythm, no bullet fragments), presenter ('owner' if ownerPresenter else maya/jonas/aisha/leo/elena/david/mei/omar), voice, and 2-letter languageCode. A videoOf cross-post gets only its native caption. On YouTube, line 1 is a 40-70 char searchable title.",
].join("\n");

const SINGLE_PASS_GROUNDING = [
  'Keep internal research IDs (e.g. i112) out of all posts. Never write "first comment" on X.',
  "The brief and claim suggest a direction. They are not proof. Check each assertion against the supplied sources. Never turn objections, illustrative examples or research into a product promise. Preserve conditions on prices and outcomes. Prefer a demonstration to a statistic. Make hypothetical examples clearly hypothetical.",
];
const BUYER_DECISION_GUIDE = [
  "Write for the buyer in the strategy. Before drafting, use ideaTension to name a specific decision they face, the detail that changes it and what a wrong call costs. Leave hookCandidates null. Write the post directly.",
  "Open in the middle of that decision. Give the reader something they can use: work through one plausible example with a concrete object, exact words or a choice they will recognize. Show why it matters. Cut the recap. Use any assigned shape without narrating the template.",
  "For product-led copy, show how one verified mechanism changes that example. For educational copy, teach the decision without naming or pitching the product. Keep the subject close enough that someone who needs the product would save it.",
  ...SINGLE_PASS_GROUNDING,
].join("\n");
const SINGLE_PASS_GUIDES = {
  buyer: BUYER_DECISION_GUIDE,
  short: BUYER_DECISION_GUIDE,
  carousel: [
    "Write for the buyer in the strategy. Use ideaTension to choose a consequential decision and the one verified detail that changes the answer. Leave hookCandidates null. Write the post directly.",
    "Give the reader something worth taking away: words they could use, a revealing comparison, a test they could run or a consequence they had missed. Lead with the sharpest part. Let that material determine the shape. Vary openings, sentence rhythm and endings across the month. Avoid a stock setup, recap or motivational closer. Never use em dashes.",
    "For educational copy, teach the decision without a pitch. For product copy, put one verified mechanism to work in the buyer's situation. In an Instagram caption, give the reader a practical test that adds to the image. In a carousel, make the first slide pose a dilemma worth swiping for. Use the remaining slides to show the evidence and resolve it. Each slide must advance the argument.",
    ...SINGLE_PASS_GROUNDING,
  ].join("\n"),
};

/**
 * cmo-v38 brand-agnostic editorial social copywriting guide.
 * Voice primacy, speaker clarity, 7 human social archetypes, internal
 * `openingAngles` selection, receipts-first anti-spec-sheet discipline,
 * verbatim legal/regulatory boundary retention, and zero AI tropes.
 */
export const CMO_V38_SOCIAL_GUIDE = [
  "Voice primacy and speaker clarity: Match the VOICE DNA block at the top first (tone, cadence, and verbatim voice examples). Keep speaker pronouns crystal clear: 'we'/'our' means the brand and its makers ONLY (NEVER attach 'our clicks', 'our traffic', 'our study', 'our survey', or 'our data' to a third-party report or external publisher's metrics; name the study or publisher cleanly), 'you' means the reader or buyer, and third person means named customers or outside companies. Never drift into third-person brand self-citation.",
  "Opening angle selection (`openingAngles`): Before drafting, use `ideaTension` to name the buyer, the sharpest verified detail, and the tension. Then write 3 genuinely distinct candidate first lines in `openingAngles` (differing in framing, rhythm, and entry point), pick the sharpest honest line to open `draft`, and set `hookCandidates: null`. NEVER start a post straight on a bare bullet list or write dry dictionary/glossary bullets ('Term: definition'); always open with a punchy human observation, tension, or concrete stake.",
  "Match each piece's assigned angle and approach to one of 7 natural human social archetypes (never announce the archetype name):",
  "- spicy_one_liner (short punchy micro take or blunt observation, 1-2 lines)",
  "- sharp_observation (grounded day-to-day pattern from real buyer reality)",
  "- contrarian_thesis (calm, defensible challenge to a default industry habit)",
  "- sharp_teardown (concrete mechanic or verified comparison showing where the bottleneck or edge lives)",
  "- confession_or_lesson (candid operator/founder admission or hard-earned lesson)",
  "- receipt_story (verified customer, pricing, or product receipt with exact scope)",
  "- relatable_frustration (recognizable everyday friction in the buyer's own vocabulary)",
  "Anti-slop and natural cadence: Write in direct present tense. Zero hedging ('We'd...', 'We think...', 'It's worth noting...'), zero opener labels ('Hard truth:', 'Observation:', 'A pattern we've noticed:', 'Reminder:', 'Hot take:', 'Unpopular opinion:'), zero 'It's not X, it's Y' or 'Not just X, but Y' parallelisms, zero forced 'Say you're...' classroom hypotheticals, zero em dashes, zero en dashes, zero sparkles, zero Markdown formatting, and zero tidy moralizing wrap-ups.",
  "Receipts-first and scoped anti-spec-sheet: Anchor claims in verified receipts rather than generic advice or feature dumps. Use the 1-2 sharpest verified details on X and short Instagram/Facebook posts, and 2-3 verified details on LinkedIn `receipt_story` or `sharp_teardown` posts. Pure `educational` posts (without `offer piece:`) stay 100% pitch-free worldview with zero brand or product plug. Retain every required legal, regulatory, and eligibility disclosure verbatim from HARD GROUNDING BOUNDARIES whenever touching regulated offers, rates, or pricing.",
  ...SINGLE_PASS_GROUNDING,
].join("\n");

const CMO_V38_SHORT_GUIDE = [
  "Voice primacy for original vertical shorts: Write in the VOICE DNA register at the top. Set `openingAngles` to 3 distinct spoken opening lines (under 6 words each), pick the sharpest one to start `script`, and set `hookCandidates: null`.",
  'Spoken rhythm: Write 40 to 60 words of natural conversational speech with zero listicle structure, zero countdowns, zero greetings, and zero filler. Use `shortFormat: "voiceover"` or `"slideshow"` only; never use `site_tour` or `top_three`.',
  "Visual and hook lockup: Make `hookLine` muted and concise (2 to 5 words adding context or stakes the voice leaves out, never repeating sentence 1). Make `visual` one concrete real-world opening scene with zero art-style, medium, era, or color-palette words. Pick up to 3 matching `[photo]` or `[section]` IDs in `visualFileIds` in story order, or `[]` when none fit.",
  "Speaker clarity and grounding: 'we'/'our' is the brand only, 'you' is the buyer. Retain required legal, regulatory, and eligibility disclosures verbatim from HARD GROUNDING BOUNDARIES. Zero em dashes, zero en dashes, zero sparkles, zero Markdown.",
  ...SINGLE_PASS_GROUNDING,
].join("\n");

const CMO_V38_CAROUSEL_GUIDE = [
  "Voice primacy for 5-slide Instagram carousels: Match VOICE DNA at the top. Put 3 distinct Slide 1 opening hooks in `openingAngles`, pick the sharpest honest dilemma for Slide 1, and set `hookCandidates: null`.",
  "5-slide escalation: Write 5 crisp slides in `slides` and `slideHeadlines` (at most 6 words per slide headline; zero 'Slide 1:' prefixes). Slide 1 poses one sharp buyer tension worth swiping for; Slides 2 to 4 escalate concrete verified mechanics, comparisons, or receipts one beat per slide; Slide 5 lands the practical takeaway or verified action. Each slide must advance the argument.",
  "Caption and visual: Make `draft` add a practical perspective or test that complements the slides instead of recapping them. Pure `educational` carousels stay pitch-free. Describe one concrete focal scene in `visual` with zero art-style, medium, era, or color-palette words. Retain required legal/regulatory disclosures verbatim. Zero em dashes, zero en dashes, zero sparkles, zero Markdown.",
  ...SINGLE_PASS_GROUNDING,
].join("\n");

const CMO_V38_VISUAL_IMAGE_GUIDE = [
  "Voice primacy for Instagram single images: Match VOICE DNA at the top. Put 3 distinct opening lines in `openingAngles`, pick the sharpest for `draft`, and set `hookCandidates: null`.",
  "3-part zero-redundancy lockup: (1) `visual` describes one concrete real-world focal scene showing the moment or object (zero art-style, medium, era, or color-palette words; do not describe text on screen); (2) `headline` (at most 6 words) states the sharp tension or hook without repeating the caption's first sentence; (3) `draft` matches the slot's angle register and adds concrete value, context, or the verified receipt without describing the image or restating `headline`.",
  "Keep 1-2 sharpest verified details, keep pure `educational` posts pitch-free, and retain required legal/regulatory disclosures verbatim from HARD GROUNDING BOUNDARIES. Zero em dashes, zero en dashes, zero sparkles, zero Markdown, zero opener labels.",
  ...SINGLE_PASS_GROUNDING,
].join("\n");

const CMO_V38_FACEBOOK_IMAGE_GUIDE = [
  "Voice primacy for Facebook single images: Match VOICE DNA at the top. Put 3 distinct opening lines in `openingAngles`, pick the most natural for `draft`, and set `hookCandidates: null`.",
  "Regular-customer moment: Write a warm, plain, 20 to 48 word post speaking directly to an everyday customer moment with 1-2 concrete verified details (no corporate jargon, no bro-labels, no spec-sheet dumping, no moralizing closer). Keep pure `educational` posts pitch-free.",
  "Visual lockup: Describe one concrete everyday scene in `visual` with zero art-style, medium, era, or color-palette words, and a crisp `headline` (at most 6 words) that complements rather than repeats `draft`. Retain required legal/regulatory disclosures verbatim. Zero em dashes, zero en dashes, zero sparkles, zero Markdown.",
  ...SINGLE_PASS_GROUNDING,
].join("\n");

const CMO_V38_MEME_GUIDE = [
  "Voice primacy for modern visual memes (`top_bar` or `two_panel`): Match VOICE DNA at the top without becoming corporate or stiff. Put 3 distinct deadpan setup/punchline concepts in `openingAngles`, pick the sharpest one for `draft`, and set `hookCandidates: null`.",
  "2-line deadpan caption: Write `draft` as exactly two short lines separated by a newline, under 135 characters combined (each line under 95 characters). Line 1 sets up a real buyer frustration or familiar moment in the buyer's actual everyday vocabulary; Line 2 lands the dry, unexpected punchline or consequence. Never explain the joke, never tack on a pitch or CTA, and never use a calendar title as the caption.",
  "Modern text-free visual scene: Describe one expressive comedic scene (for `top_bar`) or an explicit two-panel visual contrast (first panel vs second panel, for `two_panel`) in `visual`, with ZERO art-style, medium, era, or color-palette words and zero text inside the scene. Zero em dashes, zero en dashes, zero sparkles, zero Markdown.",
  ...SINGLE_PASS_GROUNDING,
].join("\n");

const SINGLE_PASS_GUIDES_V38 = {
  buyer: CMO_V38_SOCIAL_GUIDE,
  short: CMO_V38_SHORT_GUIDE,
  carousel: CMO_V38_CAROUSEL_GUIDE,
  visual_image: CMO_V38_VISUAL_IMAGE_GUIDE,
  facebook_image: CMO_V38_FACEBOOK_IMAGE_GUIDE,
  meme: CMO_V38_MEME_GUIDE,
};

/**
 * Human-first social-media-editor post craft framework: idea tension before
 * writing, structured Hook Tournament, readable platform-native copy, zero
 * educational pitching, and strict anti-slop discipline.
 */
export const CMO_HUMAN_POST_CRAFT_GUIDE = [
  "Craft (social-media-editor): Earn attention from the right reader and reward it. Write what buyers actually want to read, never a press release.",
  "1. Idea tension (`ideaTension`): Name in one line the reader, strongest verified detail, and tension before drafting. Never invent facts, derived math, anecdotes, metrics, or quotes.",
  "2. Hook Tournament (`hookCandidates`): Generate 4-6 distinct candidate hooks across varied angles (direct benefit, specific result, counterintuitive observation, concrete problem, before/after, candid admission, sharp opinion, timely implication), scored /12 on clarity, specificity, relevance, curiosity, originality, credibility (format: '[11/12 angle] ...'). Drop any 0 on clarity/credibility; open `draft` with the strongest honest line. Set `ideaTension` and `hookCandidates` to null on videoOf/already-drafted pieces.",
  "3. Format & body: Deliver the hook's promise fast. Every sentence adds signal. Follow each piece's assigned format blueprint (exact length tier, visual shape, ending rule). No forced closing questions, no robotic QA/compliance closers, no 'X is not Y. Z is.' aphorism crutch.",
  `4. Platform & approach rules: X stays tight (micro 55-140 chars, standard at most ${X_SINGLE_POST_TARGET} weighted chars; NEVER write 'first comment' on X; say 'link in the reply' ONLY when an offer link is attached). LinkedIn puts substance before the fold in natural 2-3 sentence paragraphs (NO 1-sentence-per-line theatrics or 3-word broetry). Pure \`educational\` pieces (not \`offer piece:\`) have ZERO brand, product, pricing, or waitlist pitch. On \`angle: news_share\` or \`angle: breaking_news\` (and any daily news reaction), NEVER assume the reader already saw the headline: explain plainly who announced, launched, or changed what in the first 1-2 lines (preserving \`NEWS:\` / \`BREAKING:\` or community-share leads when assigned) before giving the takeaway, and put the verified source URL in \`firstComment\`. On \`angle: industry_humor\` or \`approach: entertainment\`, commit to genuine deadpan insider wit, satirical contrast, or meme timing people actually want to screenshot and share -- never punch down on customers, never explain the joke, and never tack on a sales pitch. Product-led/promo/social-proof use first-person ('we'/'our'), avoid 'We'd...' openers, and cap any single survey stat at 2-3 posts per month. Commit 100% to each slot's \`angle:\` (or \`trend format:\`) and never print internal research IDs (e.g. i112).`,
].join("\n");

/** Max planned entries listed in the system prompt overview to avoid context overflow on large months. */
const MAX_SYSTEM_CALENDAR_OVERVIEW = 24;

function selectSystemCalendarOverview(
  live: readonly CmoCalendarEntry[],
  batchIds?: ReadonlySet<string>,
): CmoCalendarEntry[] {
  if (live.length <= MAX_SYSTEM_CALENDAR_OVERVIEW) return [...live];
  const selected: CmoCalendarEntry[] = [];
  const seen = new Set<string>();
  if (batchIds && batchIds.size > 0) {
    for (const entry of live) {
      if (batchIds.has(entry.id) && !seen.has(entry.id)) {
        selected.push(entry);
        seen.add(entry.id);
      }
    }
  }
  const remaining = MAX_SYSTEM_CALENDAR_OVERVIEW - selected.length;
  if (remaining > 0) {
    const others = live.filter((entry) => !seen.has(entry.id));
    for (const entry of others.slice(-remaining)) {
      selected.push(entry);
      seen.add(entry.id);
    }
  }
  return selected;
}

/** Most first lines of written pieces a chunk is shown (scoped per channel to avoid context overflow). */
const SAID_LINES = 30;

/** Each written piece's first line, optionally scoped to a single channel so chunks stay lean and non-repetitive. */
export function cmoSaidLines(
  calendar: readonly Pick<CmoCalendarEntry, "draft" | "channel">[],
  channel?: string,
): string[] {
  const normalizedChannel = channel ? normalizeCmoChannelKey(channel) : null;
  const source = normalizedChannel
    ? calendar.filter(
        (entry) =>
          !entry.channel ||
          normalizeCmoChannelKey(entry.channel) === normalizedChannel,
      )
    : calendar;
  const extract = (items: readonly Pick<CmoCalendarEntry, "draft">[]) =>
    items
      .flatMap((entry) => {
        const line = entry.draft?.trim().split("\n")[0]?.trim();
        return line
          ? [line.length > 90 ? `${line.slice(0, 87)}...` : line]
          : [];
      })
      .slice(-SAID_LINES);
  const scoped = extract(source);
  return scoped.length > 0 || !normalizedChannel ? scoped : extract(calendar);
}

/** Bounded-concurrency mapper preserving input order. */
async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  let cursor = 0;
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const index = cursor;
        cursor += 1;
        if (index >= items.length) return;
        results[index] = await worker(items[index]!, index);
      }
    }),
  );
  return results;
}

/** A chunk that failed writes nothing; the next call retries it. */
function chunkFailed(
  turnId: string,
  onFailure?: (fields: SafeErrorFields) => void,
) {
  return (error: unknown): WrittenPiece[] => {
    const failure = messageSafeErrorFields(error);
    onFailure?.(failure);
    emitCoreWarning(
      {
        operation: "cmo_month_writer",
        turn: { id: turnId },
        failure,
      },
      {
        message: "A chunk of the month wrote nothing",
        why: "The writer's model call or its answer failed",
        fix: "The next write_month_pieces call retries the chunk. If every chunk fails, look up the error under failure.",
        cause: error,
      },
    );
    return [];
  };
}

/**
 * An input the writer can do without (industry, site pages, the pieces'
 * points) that failed to load; the month is written without it.
 */
function writerInputFailed<T>(
  fallback: T,
  turnId: string,
  input: string,
): (error: unknown) => T {
  return failOpen(
    fallback,
    { operation: "cmo_month_writer", turn: { id: turnId }, writerInput: input },
    {
      message: "The month writer went on without one of its inputs",
      why: "Loading or saving the input threw",
      fix: "The pieces are written without it; read writerInput and the failure fields. If it repeats, the month misses that input every day.",
    },
  );
}

async function writeChunk(
  input: ExecuteSokoBotToolInput,
  request: ReturnType<typeof sokoBotModelRequest>,
  modelId: string,
  system: string,
  prompt: string,
  deadline: number,
  options: {
    reasoningEffort: ReasoningEffort;
    chunkTimeoutMs: number;
  },
): Promise<WrittenPiece[]> {
  const timeoutMs = cmoWriterModelTimeoutMs(
    deadline,
    Date.now(),
    options.chunkTimeoutMs,
  );
  if (timeoutMs <= 0) return [];
  const result = await generateText({
    ...request,
    // Bulk drafts use low or medium. Original video, retries and repairs use
    // high where supported. DeepSeek keeps its defaults on the Gateway.
    providerOptions: reasoningOptions(
      modelId,
      options.reasoningEffort,
      request.providerOptions,
    ),
    system,
    prompt,
    output: Output.object({ schema: cmoWrittenChunkSchema }),
    maxOutputTokens: 16_000,
    abortSignal: AbortSignal.timeout(timeoutMs),
    telemetry: modelCallTelemetryFor("cmo-month-writer"),
  }).catch((error) => rethrowAiGatewayFailure(error, "cmo"));
  await chargeWriterCall(input, modelId, result, options.reasoningEffort);
  return cmoWrittenChunkSchema.parse(result.output).pieces;
}

function timedOut(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "TimeoutError" || error.name === "AbortError")
  );
}

/**
 * A chunk whose call failed fast (a gateway error, an answer that did not
 * parse) is written once more. A call that ran out its time is not: no time
 * is left, and its pieces stay pending for the next call.
 */
async function writeChunkWithRetry(
  ...args: Parameters<typeof writeChunk>
): Promise<WrittenPiece[]> {
  try {
    return await writeChunk(...args);
  } catch (error) {
    if (error instanceof AiGatewayBudgetError || timedOut(error)) throw error;
    await sleep(RETRY_BACKOFF_MS);
    const [input, request, modelId, system, prompt, deadline, options] = args;
    if (
      cmoWriterModelTimeoutMs(deadline, Date.now(), options.chunkTimeoutMs) <
      RETRY_MIN_MS
    )
      throw error;
    return writeChunk(input, request, modelId, system, prompt, deadline, {
      ...options,
      reasoningEffort: "high",
    });
  }
}

/** Charged to the turn like its own steps, with its tokens. */
async function chargeWriterCall(
  input: ExecuteSokoBotToolInput,
  modelId: string,
  result: Parameters<typeof gatewayCallUsage>[0],
  reasoningEffort: ReasoningEffort,
): Promise<void> {
  const usage = gatewayCallUsage(result);
  await new RuntimeEventLog(input.turnId, input.sessionId).append(
    runtimeEvent("step.completed", { modelId, usage, reasoningEffort }),
  );
}

/**
 * The batch piece a month-check problem is about: a problem about one piece
 * starts with its id; one about a phrase in several pieces lists them, and
 * the latest of those is rewritten.
 */
export function cmoProblemPiece(
  problem: string,
  ids: ReadonlySet<string>,
): string | null {
  const named = [...problem.matchAll(/[0-9a-z][\w-]{0,63}/gi)]
    .map((match) => match[0])
    .filter((id) => ids.has(id));
  if (named.length === 0) return null;
  return problem.startsWith(named[0]!) ? named[0]! : named.at(-1)!;
}

function errorReason(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 400) : "refused";
}

function buildRefusedNextHint(
  hasBlockedCopies: boolean,
  includeBriefPieces: boolean,
  prefix = "",
): string {
  if (hasBlockedCopies) {
    return includeBriefPieces
      ? `${prefix}${FIX_REFUSED} Then call write_month_pieces again for the dependent video copies waiting on them, write the pieces your brief lists as yours and report.`
      : `${prefix}${FIX_REFUSED} Then call write_month_pieces again for the dependent video copies waiting on them, then report.`;
  }
  return includeBriefPieces
    ? `${prefix}${FIX_REFUSED} Then write the pieces your brief lists as yours and report.`
    : `${prefix}${FIX_REFUSED} Then report.`;
}

/** The month's next pieces, written at once and saved through Cuso's own tools. */
export async function writeCmoMonthPieces(
  runtime: Pick<RuntimeOperations, "executeTool">,
  input: ExecuteSokoBotToolInput,
  authorized: AuthorizedSokoBotRuntime,
): Promise<{
  written: number;
  handedBack?: string[];
  refused: CmoRefusedPiece[];
  blocked?: { id: string; title: string; waitingOn: string }[];
  left: number;
  next: string;
}> {
  const startedAt = Date.now();
  const deadline = startedAt + cmoMonthWriterBudgetMs();
  const turn = await prisma.sokoBotTurn.findUnique({
    where: { id: authorized.turn.id },
    select: { clientTurnId: true },
  });
  if (!turn?.clientTurnId?.startsWith(CMO_PRODUCTION_TURN_PREFIX))
    throw new SokoBotRuntimeValidationError(
      "write_month_pieces works in a production run only. Write a piece in chat yourself.",
    );
  const turnApprovedAtMs = parseCmoProductionTurnApprovedAtMs(
    turn.clientTurnId,
    authorized.turn.sokoBotId,
  );
  const turnSnapshot = await loadCmoProductionTurnSnapshot(authorized.turn.id);
  const cuso = await findCusoForBot(authorized.turn.sokoBotId);
  if (!cuso) throw new SokoBotRuntimeValidationError("This bot is no Cuso.");
  let summaryEmitted = false;
  let summaryBatch = 0;
  let summaryWritten = 0;
  let summaryLeft = 0;
  let getRefusedCount = () => 0;
  let chunksLaunched = 0;
  let chunkErrors = 0;
  const chunkErrorDetails: SafeErrorFields[] = [];
  let droppedOnDeadline = 0;
  let repairedCount = 0;
  const offTopicIds = new Set<string>();
  const recordChunkFailure = (fields: SafeErrorFields) => {
    chunkErrors += 1;
    chunkErrorDetails.push(fields);
  };
  const writerSummaryFields = (counts: {
    batch: number;
    written: number;
    refused: number;
    left: number;
  }) => ({
    batch: counts.batch,
    chunks: chunksLaunched,
    chunkErrors,
    ...(chunkErrorDetails.length > 0 ? { chunkErrorDetails } : {}),
    written: counts.written,
    refused: counts.refused,
    droppedOnDeadline,
    left: counts.left,
    repaired: repairedCount,
    ...(offTopicIds.size > 0
      ? {
          offTopic: offTopicIds.size,
          offTopicIds: [...offTopicIds].slice(0, 20),
        }
      : {}),
    durationMs: Math.max(0, Date.now() - startedAt),
  });
  const emitWriterSummary = (
    counts: {
      batch: number;
      written: number;
      refused: number;
      left: number;
    },
    extra?: { failure?: SafeErrorFields },
  ) => {
    summaryEmitted = true;
    const log = createCoreLogger({
      operation: "cmo_month_writer",
      project: { id: cuso.projectId },
      turn: { id: authorized.turn.id },
    });
    log.set({
      ...writerSummaryFields(counts),
      ...(extra?.failure ? { failure: extra.failure } : {}),
    });
    log.emit();
  };
  try {
    const connected = await cmoConnectedChannels(cuso.projectId);
    const read = () =>
      readCmoProduction(cuso, {
        connected,
        subscribed: true,
        now: new Date(),
        ...(turnSnapshot?.entryIds?.length
          ? { onlyForEntryIds: turnSnapshot.entryIds }
          : {}),
      });
    const readResult = await read();
    const {
      version,
      approvedAt,
      strategy,
      failedMedia,
      postRevisions,
      unpublishedCopyIdsByParent,
    } = readResult;
    if (!strategy)
      throw new SokoBotRuntimeValidationError(
        "No strategy is approved: there is no month to write.",
      );
    if (
      turnApprovedAtMs !== undefined &&
      (!version || approvedAt?.getTime() !== turnApprovedAtMs)
    ) {
      throw new SokoBotRuntimeConflictError(
        "The approved strategy changed before production ran; wait for the new approval's production run.",
      );
    }
    if (turnSnapshot && (!version || version.id !== turnSnapshot.versionId)) {
      throw new SokoBotRuntimeConflictError(
        "The approved strategy changed before production ran; wait for the new approval's production run.",
      );
    }
    const sourceVersionId = version?.id;
    // Revisions come strictly from the same Social rows that built `strategy`
    // and `pending`, never from a second Social read that could adopt a later
    // owner caption edit.
    const expectedPostRevisions = new Map<string, number>(postRevisions ?? []);
    const copyIdsOf = new Map<string, string[]>();
    if (unpublishedCopyIdsByParent) {
      for (const [parentId, ids] of unpublishedCopyIdsByParent) {
        copyIdsOf.set(parentId, [...ids]);
      }
    } else {
      for (const entry of strategy.calendar) {
        if (
          !entry.videoOf ||
          entry.status === "published" ||
          entry.status === "skipped"
        ) {
          continue;
        }
        copyIdsOf.set(entry.videoOf, [
          ...(copyIdsOf.get(entry.videoOf) ?? []),
          entry.id,
        ]);
      }
    }
    const saveGuardsFor = (
      entries: readonly CmoCalendarEntry[],
    ): Pick<
      ExecuteSokoBotToolInput,
      "cmoBaseVersionId" | "cmoExpectedPostRevisions"
    > => {
      const revisions: Record<string, number> = {};
      for (const entry of entries) {
        const revision = expectedPostRevisions.get(entry.id);
        if (revision !== undefined) revisions[entry.id] = revision;
        for (const copyId of copyIdsOf.get(entry.id) ?? []) {
          const copyRevision = expectedPostRevisions.get(copyId);
          if (copyRevision !== undefined) revisions[copyId] = copyRevision;
        }
      }
      return {
        ...(sourceVersionId ? { cmoBaseVersionId: sourceVersionId } : {}),
        ...(Object.keys(revisions).length > 0
          ? { cmoExpectedPostRevisions: revisions }
          : {}),
      };
    };
    const advanceSavedRevisions = (
      entries: readonly CmoCalendarEntry[],
    ): void => {
      for (const entry of entries) {
        const revision = expectedPostRevisions.get(entry.id);
        if (revision !== undefined) {
          expectedPostRevisions.set(entry.id, revision + 1);
        }
        for (const copyId of copyIdsOf.get(entry.id) ?? []) {
          const copyRevision = expectedPostRevisions.get(copyId);
          if (copyRevision !== undefined) {
            expectedPostRevisions.set(copyId, copyRevision + 1);
          }
        }
      }
    };
    // Write parent video pieces before their videoOf child copies so child
    // captions always see the parent's finished script and visual.
    const failedVisualParents = new Set(
      strategy.calendar
        .filter(
          (entry) =>
            failedMedia.has(entry.id) &&
            cmoPieceNeedsMedia(entry) &&
            !cmoPieceIsTalking(entry),
        )
        .map((entry) => entry.id),
    );
    const shorts = cmoWritesShorts(authorized.turn.versionId);
    const parentVideoReady = (
      entry: Pick<
        CmoCalendarEntry,
        "format" | "channel" | "shortFormat" | "script" | "visual"
      >,
    ): boolean => {
      if (cmoPieceIsTalking(entry)) return Boolean(entry.script?.trim());
      if (shorts && cmoPieceIsVideo(entry))
        return Boolean(
          entry.shortFormat &&
            entry.script?.trim() &&
            (entry.shortFormat === "voiceover" || entry.visual?.trim()),
        );
      return Boolean(entry.script?.trim() || entry.visual?.trim());
    };
    const readyParentIds = new Set(
      strategy.calendar
        .filter(
          (entry) =>
            !failedVisualParents.has(entry.id) && parentVideoReady(entry),
        )
        .map((entry) => entry.id),
    );
    // Pieces an earlier call of this turn handed back are Cuso's to fix: taking
    // them again would write the same first page forever.
    const handedBack = await handedBackThisTurn(authorized.turn.id);
    const scopeIds = turnSnapshot?.entryIds
      ? new Set(turnSnapshot.entryIds)
      : null;
    const scopePending = (readValue: Awaited<ReturnType<typeof read>>) =>
      scopeIds
        ? readValue.pending.filter((piece) =>
            matchesCmoProductionEntryScope(
              piece,
              scopeIds,
              readValue.pieceEntryIds,
            ),
          )
        : readValue.pending;
    const hasRemainingCusoPieces = (
      readValue: Awaited<ReturnType<typeof read>>,
      scoped: readonly CmoPiece[],
      writerIds: ReadonlySet<string>,
    ) =>
      scoped.some(
        (piece) =>
          !writerIds.has(piece.id) &&
          cmoPieceNeedsProductionRun(piece, {
            connected,
            failedMedia: readValue.failedMedia,
            schedulesEveryPost: true,
          }),
      );
    const scopedPending = scopePending(readResult);
    const allWriterPieces = cmoWriterPieces(scopedPending);
    const pendingIds = new Set(allWriterPieces.map((piece) => piece.id));
    const hasCusoPiecesBeforeWrite = hasRemainingCusoPieces(
      readResult,
      scopedPending,
      pendingIds,
    );
    const waitingOnHandedBackParent = (piece: CmoPiece) =>
      Boolean(
        piece.videoOf &&
          handedBack.has(piece.videoOf) &&
          !readyParentIds.has(piece.videoOf),
      );
    const waitingOnParent = (piece: CmoPiece) =>
      Boolean(
        piece.videoOf &&
          (pendingIds.has(piece.videoOf) ||
            failedVisualParents.has(piece.videoOf)),
      );
    const eligiblePending = allWriterPieces.filter(
      (piece) => !handedBack.has(piece.id) && !waitingOnHandedBackParent(piece),
    );
    const orderedPending = [
      ...eligiblePending.filter((piece) => !waitingOnParent(piece)),
      ...eligiblePending.filter((piece) => waitingOnParent(piece)),
    ];
    const batch = orderedPending.slice(0, PIECES_PER_CALL);
    summaryBatch = batch.length;
    summaryLeft = orderedPending.length;
    if (batch.length === 0) {
      const stillHandedBack = allWriterPieces.some((piece) =>
        handedBack.has(piece.id),
      );
      const earlyBlocked = allWriterPieces.filter(
        (piece) =>
          !handedBack.has(piece.id) && waitingOnHandedBackParent(piece),
      );
      emitWriterSummary({ batch: 0, written: 0, refused: 0, left: 0 });
      return {
        written: 0,
        refused: [],
        ...(earlyBlocked.length > 0
          ? {
              blocked: earlyBlocked.map((piece) => ({
                id: piece.id,
                title: piece.title,
                waitingOn: piece.videoOf!,
              })),
            }
          : {}),
        left: 0,
        next: stillHandedBack
          ? buildRefusedNextHint(
              earlyBlocked.length > 0,
              scopeIds === null || hasCusoPiecesBeforeWrite,
              "Nothing new is left for Core to write. ",
            )
          : earlyBlocked.length > 0
            ? "Write the replacement visual for the parent video pieces listed in your brief (save_strategy part pieces), then call write_month_pieces again for the dependent video copies waiting on them, then report."
            : scopeIds !== null && !hasCusoPiecesBeforeWrite
              ? "All scoped pieces are written. Report with report_update kind production and end with DONE:. Leave all other calendar entries untouched."
              : "Nothing is left for Core to write. Write the pieces your brief lists as yours, then report.",
      };
    }

    const brandBrain =
      (await getBrandBrain(cuso.projectId))?.body ?? cuso.brandBrain;
    const brain = parseBrandBrain(brandBrain);
    const brand = buildCmoHarnessBrand({
      cuso: { ...cuso, brandBrain },
      colours: [],
      strategy,
    });
    const varied = cmoMakesVariedMonth(authorized.turn.versionId);
    const sceneVisuals = cmoWritesSceneVisuals(authorized.turn.versionId);
    const picksPictures = cmoPicksPictures(authorized.turn.versionId);
    const praise = await cmoPraiseOnly(cmoProofPoints(brain));
    await chargeCheck(input, SOKO_BOT_JEV_MODEL, praise.costUsd);
    const proof = praise.points;
    const styles = referenceLibraryAvailable();
    const botVersion = getSokoBotVersion(authorized.turn.versionId);
    const writerConfig = cmoWriterModelConfig(botVersion);
    const { modelId, reasoningEffort, chunkTimeoutMs } = writerConfig;
    // The polish pass runs on the version's post writer (cmo-v45: GPT-6.2 Sol).
    const polishModel = botVersion.postWriterModel ?? CMO_POST_HUMANIZER_MODEL;
    const turnPurpose = sokoBotTurnPurpose({
      clientTurnId: turn.clientTurnId,
      versionId: authorized.turn.versionId,
    });
    const requestByModel = new Map<
      string,
      ReturnType<typeof sokoBotModelRequest>
    >();
    const modelRequestFor = (targetModelId: string) => {
      const cached = requestByModel.get(targetModelId);
      if (cached) return cached;
      const built = sokoBotModelRequest({
        role: "agent",
        model: targetModelId,
        purpose: turnPurpose,
      });
      requestByModel.set(targetModelId, built);
      return built;
    };
    const request = modelRequestFor(modelId);
    // cmo-v20: each piece's point and the offer pieces, before any chunk runs.
    const points = cmoMarksPoints(authorized.turn.versionId);
    const scopedOfferOnlyIds =
      scopeIds !== null
        ? new Set([
            ...pendingIds,
            ...[...pendingIds].flatMap((id) => {
              const entryId = readResult.pieceEntryIds?.get(id);
              return entryId ? [entryId] : [];
            }),
          ])
        : undefined;
    const offerIds = points
      ? cmoOfferPieceIds(
          strategy,
          scopeIds !== null
            ? { scoped: true, onlyIds: scopedOfferOnlyIds }
            : undefined,
        )
      : new Set<string>();
    const offers = new Map(
      batch.flatMap((piece) =>
        offerIds.has(piece.id) ||
        offerIds.has(readResult.pieceEntryIds?.get(piece.id) ?? "")
          ? [[piece.id, cmoOfferLine(piece.channel, strategy.offer)] as const]
          : [],
      ),
    );
    // cmo-v21: the buyer's industry, recent verified daily news, site pages,
    // brand pictures, and owner presenter loaded in parallel (no serial awaits).
    const readsSitePages = cmoReadsSitePages(authorized.turn.versionId);
    const [
      industry,
      dailyNewsLines,
      sitePagesResult,
      brandPicturesAll,
      ownerPresenter,
    ] = await Promise.all([
      cmoReadsIndustry(authorized.turn.versionId)
        ? readCmoIndustry(cuso.projectId).catch(
            writerInputFailed(null, authorized.turn.id, "industry"),
          )
        : Promise.resolve(null),
      readRecentCmoDailyNewsLines(cuso.projectId).catch(() => []),
      readsSitePages
        ? readCmoSitePages(cuso.projectId).catch(
            writerInputFailed(null, authorized.turn.id, "site_pages"),
          )
        : Promise.resolve(null),
      listCmoBrandPictures(cuso.projectId),
      hasConsentedCmoPresenter(cuso.projectId).catch(() => false),
    ]);
    const sitePagesList = (sitePagesResult?.pages ?? []).filter(
      (p) => !isCmoUserSitePage(p),
    );
    const editorial = cmoEditorialContext(
      brain,
      sitePagesResult?.pages ?? [],
      cuso.websiteUrl,
      proof,
    );
    const picturesById = new Map(
      brandPicturesAll.map((pic) => [pic.fileId, pic]),
    );
    const versionSkills = botVersion.skills;
    const editorialCraft = cmoUsesEditorialCraft(botVersion);
    const editorialSocialV38 = botVersion.editorialSocialV38 === true;
    const siteSignatureLines = sitePagesList.flatMap(
      (page) => page.signatureLines ?? [],
    );
    const gtmChannelWeighting = cmoUsesGtmChannelWeighting(botVersion);
    const channelRoleOf = new Map(
      (strategy.channels ?? []).map((channel) => [
        normalizeCmoChannelKey(channel.channel),
        channel.role,
      ]),
    );
    const chunkModelFor = (channel: string) => {
      const cfg = cmoWriterModelConfig(
        botVersion,
        channelRoleOf.get(normalizeCmoChannelKey(channel)),
      );
      return {
        ...cfg,
        request: modelRequestFor(cfg.modelId),
      };
    };
    const [channelTrendFormats, productContext, fallbackRejectedIds] =
      await Promise.all([
        cmoUsesTrendRadar(botVersion)
          ? buildChannelTrendFormatMap({
              projectId: cuso.projectId,
              channels: [...new Set(batch.map((piece) => piece.channel))],
            }).catch((error) => {
              emitCoreWarning(
                {
                  operation: "cmo_writer_trend_formats",
                  project: { id: cuso.projectId },
                },
                {
                  message: "Could not build channel trend format guidance",
                  why: "Trend Radar channel format query threw",
                  fix: "Month writer continues without Trend Radar format guidance.",
                },
                { failure: messageSafeErrorFields(error) },
              );
              return new Map<string, string>();
            })
          : Promise.resolve(new Map<string, string>()),
        editorialCraft &&
        readsSitePages &&
        sitePagesList.length > 0 &&
        version?.id
          ? loadCmoProductContextForBatch({
              projectId: cuso.projectId,
              strategyVersionId: version.id,
              pieces: batch,
              sitePages: sitePagesList,
              entryIdOf: (id) => readResult.pieceEntryIds?.get(id),
            }).catch(() => null)
          : Promise.resolve(null),
        editorialCraft &&
        version?.id &&
        (industry?.items.length ?? 0) > 0 &&
        (!readsSitePages || sitePagesList.length === 0)
          ? readCmoStoryBankRejectedSourceIds(cuso.projectId, version.id).catch(
              () => new Set<string>(),
            )
          : Promise.resolve(new Set<string>()),
      ]);
    const rejectedIndustryIds =
      productContext?.rejectedSourceIds ?? fallbackRejectedIds;
    const nonRejectedIndustryItems = industry?.items
      ? filterRejectedCmoIndustryItems(industry.items, rejectedIndustryIds)
      : [];
    const selectedIndustryItems =
      nonRejectedIndustryItems.length > 0
        ? editorialCraft
          ? selectWriterIndustryItems(nonRejectedIndustryItems, batch)
          : nonRejectedIndustryItems
        : [];
    const combinedIndustryLines = [
      ...selectedIndustryItems.map(cmoIndustryLine),
      ...dailyNewsLines,
    ];
    const activeCalendarEntries = editorialCraft
      ? strategy.calendar.filter((entry) => entry.status !== "skipped")
      : [];
    const voiceProfile = classifyCmoVoiceProfile(brain?.voice);
    const seedKey = version?.id ?? cuso.projectId;
    const formatByEntryId: Map<string, CmoPostFormatBlueprint> = editorialCraft
      ? assignCmoPostFormats(activeCalendarEntries, {
          voiceProfile,
          seedKey,
        })
      : new Map();
    const hookOpenerByEntryId: Map<string, CmoHookOpener> =
      editorialCraft && !editorialSocialV38
        ? assignCmoHookOpeners(activeCalendarEntries, {
            voiceProfile,
            seedKey,
            formatsById: formatByEntryId,
          })
        : new Map();
    const formatForPiece = (
      piece: CmoPiece,
    ): CmoPostFormatBlueprint | undefined => {
      const blueprint =
        formatByEntryId.get(
          readResult.pieceEntryIds?.get(piece.id) ?? piece.id,
        ) ?? formatByEntryId.get(piece.id);
      return blueprint && cmoChecksPostFaults(botVersion)
        ? cmoPlainLabelBlueprint(blueprint)
        : blueprint;
    };
    const hookOpenerForPiece = (piece: CmoPiece): CmoHookOpener | undefined =>
      editorialSocialV38
        ? undefined
        : (hookOpenerByEntryId.get(
            readResult.pieceEntryIds?.get(piece.id) ?? piece.id,
          ) ?? hookOpenerByEntryId.get(piece.id));
    const feedEntries = picksPictures
      ? strategy.calendar.filter(cmoPieceTakesStyle)
      : [];
    const feedImages = planFeedImages(feedEntries);
    const entryById = new Map(feedEntries.map((entry) => [entry.id, entry]));
    const photoCounts = new Map<string, number>();
    const photoIndices = new Map<string, number>();
    for (const [id, treatment] of feedImages) {
      const entry = entryById.get(id)!;
      if ((entry.imageTreatment ?? treatment) !== "photo") continue;
      const index = photoCounts.get(entry.channel) ?? 0;
      photoIndices.set(id, index);
      photoCounts.set(entry.channel, index + 1);
    }
    const feedEntryId = (piece: CmoPiece) =>
      feedImages.has(piece.id)
        ? piece.id
        : (readResult.pieceEntryIds?.get(piece.id) ?? piece.id);
    const imageFor = (piece: CmoPiece) =>
      piece.imageTreatment ?? feedImages.get(feedEntryId(piece));
    const visualPlan = (piece: CmoPiece, written: WrittenPiece) => {
      const preferred = imageFor(piece);
      const slideCount = cmoPieceSlides({
        ...piece,
        slides: written.slides ?? undefined,
      });
      const imageTreatment =
        preferred &&
        cmoPieceTakesStyle(piece) &&
        piece.angle !== "industry_humor"
          ? chooseFeedImage(
              preferred,
              { ...written, brandPictures: brandPicturesAll },
              piece.format,
              slideCount,
            )
          : undefined;
      return { slideCount, imageTreatment };
    };
    const hasProductPhoto = brandPicturesAll.some(
      (pic) => pic.kind === "photo",
    );
    const formatDirectivesOf = (
      chunk: readonly CmoPiece[],
      singlePass?: SinglePassMode,
    ): string[] | undefined => {
      const lines = chunk.flatMap((piece) => {
        if (piece.videoOf) return [];
        const bp = formatForPiece(piece);
        const image = imageFor(piece);
        const direction = image
          ? [
              `- ${piece.id}: ${feedImageDirection(
                image,
                piece,
                hasProductPhoto,
                {
                  carousel: cmoPieceSlides(piece) > 0,
                  photoIndex: photoIndices.get(feedEntryId(piece)),
                },
              )}`,
            ]
          : [];
        if (
          !bp ||
          singlePass === "carousel" ||
          singlePass === "meme" ||
          (!editorialSocialV38 &&
            singlePass &&
            piece.approach === "product-led")
        )
          return direction;
        return [
          ...direction,
          `- ${piece.id} (${piece.channel}/${piece.approach ?? "educational"}): ${formatBlueprintDirective(
            bp,
            {
              channel: piece.channel,
              approach: piece.approach,
              hasOfferLink: offers.has(piece.id),
              hookOpener: hookOpenerForPiece(piece),
            },
          )}`,
        ];
      });
      return lines.length > 0 ? lines : undefined;
    };
    const proofLeadForChunk = (chunkIndex: number, chunkTotal: number) =>
      editorialCraft ? [] : cmoChunkProof(proof, chunkIndex, chunkTotal);
    const batchIds = new Set(batch.map((piece) => piece.id));
    const systemInput = {
      ...(editorialSocialV38 ? { editorialSocialV38: true } : {}),
      ...(siteSignatureLines.length > 0 ? { siteSignatureLines } : {}),
      businessName: cuso.businessName,
      strategy,
      brain,
      proof,
      editorial,
      brandPictures: brandPicturesAll.filter((picture) => !picture.fromSite),
      styles,
      varied,
      scenes: sceneVisuals,
      picked: picksPictures,
      chunkSkills: points,
      versionSkills,
      ...(shorts ? { shorts: { website: Boolean(cuso.websiteUrl) } } : {}),
      sitePages: readsSitePages ? cmoWriterSitePages(sitePagesList) : undefined,
      industry:
        combinedIndustryLines.length > 0 ? combinedIndustryLines : undefined,
      ...(gtmChannelWeighting ? { gtmChannelWeighting: true } : {}),
      ...(ownerPresenter ? { ownerPresenter: true } : {}),
      batchIds,
    };
    const system = cmoWriterSystem(systemInput);
    const revisedWriterSkills = cmoRevisedWritingSkills(
      versionSkills,
      WRITING_SKILLS,
    );
    const skillOf = (channel: string, chunk?: readonly CmoPiece[]) =>
      points
        ? editorialCraft
          ? cmoCompactChannelSkill(
              channel,
              revisedWriterSkills,
              chunk?.map((piece) => piece.format),
            )
          : writingSkillsBrief([channel], revisedWriterSkills)
        : undefined;
    const gtmGuidanceOf = (channel: string) =>
      gtmChannelWeighting
        ? cmoGtmChannelTierGuidance({
            gtmModel: brain?.gtmModel ?? null,
            channel,
            role: channelRoleOf.get(normalizeCmoChannelKey(channel)),
          }) || undefined
        : undefined;
    const trendGuidanceOf = (channel: string) =>
      channelTrendFormats.get(normalizeCmoChannelKey(channel)) || undefined;
    const sharedWords = sharedPillarWords(strategy, cuso.businessName);
    const topicScope = cmoTopicScope({
      businessName: cuso.businessName,
      brain,
      mainTopics: industry?.mainTopics,
    });
    const byId = new Map(batch.map((piece) => [piece.id, piece]));
    // Every style reference the month already uses: each piece gets its own.
    const usedStyles = new Set(
      strategy.calendar.flatMap((entry) => entry.styleReferenceId ?? []),
    );
    // cmo-v8: each styled piece's kind of print, so a pick keeps the kind rules.
    const kindOf = new Map(
      varied
        ? (
            await prisma.referenceImage.findMany({
              where: { id: { in: [...usedStyles] } },
              select: { id: true, kind: true },
            })
          ).map((row) => [row.id, row.kind])
        : [],
    );
    const kinded: CmoKindedPiece[] = strategy.calendar.flatMap((entry) => {
      const kind = entry.styleReferenceId
        ? kindOf.get(entry.styleReferenceId)
        : undefined;
      return kind
        ? [
            {
              id: entry.id,
              videoOf: entry.videoOf,
              channel: entry.channel,
              date: entry.date,
              time: entry.time,
              kind,
            },
          ]
        : [];
    });
    // The picture kinds this call gave, beside those the calendar already holds.
    const pictureKinds = new Map<string, PictureKind>();
    const planned = strategy.calendar.filter(
      (entry) => entry.status !== "skipped" && cmoPieceTakesStyle(entry),
    ).length;
    let saveCall = 0;
    const child = (
      capability: "save_strategy" | "update_social_post",
      body: unknown,
      extra?: Pick<
        ExecuteSokoBotToolInput,
        "cmoBaseVersionId" | "cmoExpectedPostRevisions"
      >,
    ) =>
      runtime.executeTool({
        ...input,
        ...extra,
        capability,
        toolCallId: `${input.toolCallId}:${(saveCall += 1)}`,
        input: body,
      });

    // cmo-v20: the batch's points first, in a call of their own (60 pieces
    // took about a minute), saved as each entry's claim; the next call writes.
    if (points) {
      const open = cmoUnclaimed(strategy.calendar).filter((entry) =>
        byId.has(entry.id),
      );
      const assigned =
        open.length === 0
          ? new Map<string, string>()
          : await assignCmoPoints({
              request,
              strategy,
              brain,
              proof,
              only: new Set(open.map((entry) => entry.id)),
              timeoutMs: cmoWriterModelTimeoutMs(
                deadline,
                Date.now(),
                chunkTimeoutMs,
              ),
              industry: selectedIndustryItems,
              modelId,
              reasoningEffort,
            })
              .then(async ({ claims, call }) => {
                if (call)
                  await chargeWriterCall(input, modelId, call, reasoningEffort);
                return claims;
              })
              .catch(
                writerInputFailed(
                  new Map<string, string>(),
                  authorized.turn.id,
                  "points",
                ),
              );
      const pointEntries = open.flatMap((entry) => {
        const claim = assigned.get(entry.id);
        return claim ? [{ ...pieceEntry(entry), claim }] : [];
      });
      const saved =
        pointEntries.length > 0 &&
        (await child(
          "save_strategy",
          {
            part: "pieces",
            strategy: { calendar: pointEntries },
          },
          saveGuardsFor(pointEntries),
        ).then(
          () => true,
          writerInputFailed(false, authorized.turn.id, "points_save"),
        ));
      if (saved) {
        emitWriterSummary({
          batch: batch.length,
          written: 0,
          refused: 0,
          left: batch.length,
        });
        return {
          written: 0,
          refused: [],
          left: batch.length,
          next: "Core gave each piece its point. Call write_month_pieces again to write them.",
        };
      }
    }

    const primaryIds = new Set(
      batch
        .filter((piece) => !piece.videoOf || !batchIds.has(piece.videoOf))
        .map((piece) => piece.id),
    );
    const parentVideos = new Map<
      string,
      {
        format: string;
        channel: string;
        shortFormat?: CmoCalendarEntry["shortFormat"];
        script?: string;
        visual?: string;
      }
    >();
    const savedShorts = new Set<string>();
    for (const entry of strategy.calendar) {
      if (entry.shortFormat && entry.script?.trim()) savedShorts.add(entry.id);
      // Do not pre-seed any parent whose previous media failed or whose
      // script/visual is incomplete (whether in this batch or waiting outside
      // it): dependent videoOf children must wait until a replacement visual is
      // saved.
      const needsReplacementVisual = failedVisualParents.has(entry.id);
      const inBatchRewrite =
        primaryIds.has(entry.id) &&
        (failedMedia.has(entry.id) || !parentVideoReady(entry));
      if (
        !needsReplacementVisual &&
        !inBatchRewrite &&
        parentVideoReady(entry)
      ) {
        parentVideos.set(entry.id, {
          format: entry.format,
          channel: entry.channel,
          ...(entry.shortFormat ? { shortFormat: entry.shortFormat } : {}),
          ...(entry.script?.trim() ? { script: entry.script } : {}),
          ...(entry.visual?.trim() ? { visual: entry.visual } : {}),
        });
      }
    }
    const recordParentVideo = (entry: CmoCalendarEntry) => {
      if (entry.shortFormat && entry.script?.trim()) savedShorts.add(entry.id);
      if (!entry.script?.trim() && !entry.visual?.trim()) return;
      const existing = byId.get(entry.id);
      const prev = parentVideos.get(entry.id);
      const next = {
        format: entry.format,
        channel: entry.channel,
        ...(existing?.shortFormat ? { shortFormat: existing.shortFormat } : {}),
        ...(existing?.script?.trim() ? { script: existing.script } : {}),
        ...(prev?.shortFormat ? { shortFormat: prev.shortFormat } : {}),
        ...(prev?.script ? { script: prev.script } : {}),
        ...(prev?.visual ? { visual: prev.visual } : {}),
        ...(entry.shortFormat ? { shortFormat: entry.shortFormat } : {}),
        ...(entry.script?.trim() ? { script: entry.script } : {}),
        ...(entry.visual?.trim() ? { visual: entry.visual } : {}),
      };
      if (parentVideoReady(next)) parentVideos.set(entry.id, next);
    };
    const hydrateVideoChild = (piece: CmoPiece): CmoPiece => {
      if (!piece.videoOf) return piece;
      const parent = parentVideos.get(piece.videoOf);
      if (!parent) return piece;
      return {
        ...piece,
        ...(parent.shortFormat ? { shortFormat: parent.shortFormat } : {}),
        ...(parent.script ? { script: parent.script } : {}),
        ...(parent.visual ? { visual: parent.visual } : {}),
      };
    };

    type PreparedEntryWork =
      | { kind: "refused"; reason: string }
      | { kind: "direct"; entry: CmoCalendarEntry | null }
      | {
          kind: "media";
          visual: string;
          short: ReturnType<typeof cmoShortOf>;
          needsStyle: boolean;
          purpose: WrittenPiece["purpose"];
        };

    interface WriterRefusal {
      draft: string | null;
      reason: string;
      needsEntry: boolean;
      needsDraft: boolean;
      mustChangeDraft?: boolean;
    }

    interface SaveOutcome {
      refused: Map<string, WriterRefusal>;
      savedEntries: Set<string>;
      savedDrafts: Map<string, string>;
    }

    const savedDraftById = new Map<string, string>();

    const allowedKindsFor = (
      piece: CmoPiece,
      purpose: WrittenPiece["purpose"],
    ) => {
      const resolvedPurpose = purpose ?? undefined;
      return cmoAllowedKinds({
        piece,
        month: kinded,
        infographicSuits: infographicSuits(resolvedPurpose),
        planned,
      }).filter((kind) => !picksPictures || LAYOUT_KINDS.has(kind));
    };

    const prepareEntryWork = (
      piece: CmoPiece,
      written: WrittenPiece,
    ): PreparedEntryWork => {
      if (
        !piece.videoOf &&
        (cmoPieceIsVideo(piece) || cmoPieceIsTalking(piece))
      ) {
        const problem = shortOpeningProblem(written.script, written.hookLine);
        if (problem) return { kind: "refused", reason: problem };
      }
      if (
        isCmoMemePiece(piece) &&
        !memeLines(written.draft || piece.draft).length
      ) {
        return {
          kind: "refused",
          reason:
            "Write the missing meme draft as two short lines under 95 characters each. Give the real buyer situation and its unexpected payoff. Never use the calendar title as the caption.",
        };
      }
      const talking = cmoPieceIsTalking(piece) && !piece.videoOf;
      if (talking) {
        const voice = clipTalkingVoice(written.voice);
        return {
          kind: "direct",
          entry: written.script
            ? {
                ...pieceEntry(piece),
                script: written.script,
                ...(ownerPresenter
                  ? { presenter: "owner" }
                  : written.presenter
                    ? { presenter: written.presenter }
                    : {}),
                ...(voice ? { voice } : {}),
                ...scriptLanguage(written.languageCode),
              }
            : null,
        };
      }
      const needsShortScript =
        shorts && cmoPieceIsVideo(piece) && !piece.videoOf;
      const hasSavedShort = Boolean(
        (piece.shortFormat && piece.script) || savedShorts.has(piece.id),
      );
      const short = needsShortScript
        ? cmoShortOf(written, Boolean(cuso.websiteUrl))
        : null;
      if (
        needsShortScript &&
        !short &&
        (!hasSavedShort ||
          written.shortFormat !== null ||
          written.script !== null)
      ) {
        return { kind: "refused", reason: shortVideoRefusalReason(written) };
      }
      if (
        needsShortScript &&
        failedMedia.has(piece.id) &&
        piece.shortFormat === "voiceover" &&
        (!short ||
          (short.shortFormat === "voiceover" &&
            short.script === piece.script?.trim()))
      ) {
        return {
          kind: "refused",
          reason: "Its previous voiceover failed. Write a different script.",
        };
      }
      if (short?.shortFormat === "voiceover") {
        return {
          kind: "direct",
          entry: {
            ...pieceEntry(piece),
            ...short,
            visualFileIds: (written.visualFileIds ?? []).slice(0, 3),
          },
        };
      }
      const normalizeVisual = (value: string | null | undefined) =>
        (value ?? "").trim().replace(/\s+/g, " ");
      const needsReplacementVisual =
        failedMedia.has(piece.id) &&
        cmoPieceNeedsMedia(piece) &&
        !cmoPieceIsTalking(piece);
      const rawWrittenVisual = written.visual?.trim() || null;
      const writtenVisual =
        rawWrittenVisual &&
        styles &&
        sceneVisuals &&
        cmoPieceTakesStyle(piece) &&
        visualPlan(piece, written).imageTreatment !== "photo"
          ? sanitizeCmoSceneVisual(rawWrittenVisual)
          : rawWrittenVisual;
      if (
        needsReplacementVisual &&
        (!writtenVisual ||
          (piece.visual?.trim() &&
            normalizeVisual(writtenVisual) === normalizeVisual(piece.visual)))
      ) {
        return {
          kind: "refused",
          reason:
            "Its previous visual failed: write a different visual description.",
        };
      }
      const visual = writtenVisual
        ? writtenVisual
        : short && piece.visual?.trim() && !needsReplacementVisual
          ? piece.visual
          : null;
      if (needsShortScript && short && !visual) {
        return {
          kind: "refused",
          reason:
            "Short video needs a visual description alongside its shortFormat and spoken script.",
        };
      }
      if (!cmoPieceNeedsMedia(piece) || cmoPieceIsTalking(piece) || !visual)
        return { kind: "direct", entry: null };
      return {
        kind: "media",
        visual,
        short,
        needsStyle: styles && cmoPieceTakesStyle(piece),
        purpose: varied ? written.purpose : null,
      };
    };

    /** Saves a chunk's results; returns what each piece's check refused. */
    const save = async (
      results: readonly WrittenPiece[],
      allowedIds: ReadonlySet<string>,
      repairRefusals?: ReadonlyMap<string, WriterRefusal>,
    ): Promise<SaveOutcome> => {
      const refused = new Map<string, WriterRefusal>();
      const savedEntries = new Set<string>();
      const savedDrafts = new Map<string, string>();
      const droppedOnDeadlineIds = new Set<string>();
      const seen = new Set<string>();
      const mine: WrittenPiece[] = [];
      for (const written of results) {
        if (
          !allowedIds.has(written.id) ||
          !byId.has(written.id) ||
          seen.has(written.id)
        )
          continue;
        seen.add(written.id);
        const piece = byId.get(written.id)!;
        const copy = written.draft?.trim() || written.script?.trim();
        // The planned entry counts with the copy: a post whose plan names its
        // product or topic passes, so only pieces planned off topic go back.
        // Brands without main topics yet are researched again first.
        const offTopic =
          copy &&
          piece.pillar &&
          !piece.videoOf &&
          topicScope.mainTopics.length > 0
            ? cmoTopicProblem(
                piece,
                [copy, piece.title, piece.hook, piece.brief, piece.claim]
                  .filter(Boolean)
                  .join(" "),
                topicScope,
              )
            : null;
        if (offTopic) offTopicIds.add(piece.id);
        else offTopicIds.delete(piece.id);
        const drift =
          offTopic || (copy && pillarDrift(piece, copy, strategy, sharedWords));
        if (drift) {
          const prior = repairRefusals?.get(piece.id);
          refused.set(piece.id, {
            ...(prior ?? {
              needsDraft: !piece.draft?.trim(),
              needsEntry: cmoPieceNeedsMedia(piece) || Boolean(written.script),
            }),
            draft: written.draft,
            reason: drift,
          });
          continue;
        }
        mine.push(written);
      }
      const prepared = mine.map((written) => {
        const piece = byId.get(written.id)!;
        const prior = repairRefusals?.get(piece.id);
        // Caption-only repair: keep the already-saved visual/style/script intact
        // so Core never re-picks a style reference or regenerates paid media.
        if (prior && !prior.needsEntry) {
          return {
            piece,
            written,
            plan: { kind: "direct", entry: null } as PreparedEntryWork,
          };
        }
        return { piece, written, plan: prepareEntryWork(piece, written) };
      });
      // Pre-fetch style candidates in parallel without mutating `usedStyles` or
      // `kinded`; selection still runs one at a time in date order below so
      // neighbor kind and style-uniqueness rules stay deterministic.
      type PrefetchedStyleResult =
        | {
            ok: true;
            references: Awaited<ReturnType<typeof findStyleReferences>>;
          }
        | { ok: false; error: unknown };
      const prefetchedStyles = new Map<string, PrefetchedStyleResult>();
      const entriesBeforeDeadline = Date.now() < deadline;
      if (entriesBeforeDeadline) {
        const excludeSnapshot = [...usedStyles];
        const styleTargets = prepared.filter(
          (
            item,
          ): item is {
            piece: CmoPiece;
            written: WrittenPiece;
            plan: Extract<PreparedEntryWork, { kind: "media" }>;
          } => item.plan.kind === "media" && item.plan.needsStyle,
        );
        const fetched = await mapWithConcurrency(
          styleTargets,
          STYLE_PREFETCH_CONCURRENCY,
          async ({ piece, written, plan }): Promise<PrefetchedStyleResult> => {
            try {
              const references = await findStyleReferences({
                about: written.styleLook || plan.visual,
                limit: 8,
                exclude: excludeSnapshot,
                ...(varied
                  ? {
                      purpose: plan.purpose ?? undefined,
                      kinds: allowedKindsFor(piece, plan.purpose),
                    }
                  : {}),
              });
              return { ok: true, references };
            } catch (error) {
              return { ok: false, error };
            }
          },
        );
        styleTargets.forEach((target, index) => {
          const result = fetched[index];
          if (result) prefetchedStyles.set(target.piece.id, result);
        });
      }
      // One at a time, in date order: each pick sees the kind its neighbour took.
      const entries: CmoCalendarEntry[] = [];
      for (const { piece, written, plan } of prepared) {
        if (plan.kind === "refused") {
          refused.set(piece.id, {
            draft: written.draft,
            reason: plan.reason,
            needsEntry: true,
            needsDraft: !savedDraftById.has(piece.id) && !piece.draft?.trim(),
          });
          continue;
        }
        if (plan.kind === "direct") {
          if (plan.entry) entries.push(plan.entry);
          continue;
        }
        let styleReferenceId: string | undefined;
        if (plan.needsStyle && entriesBeforeDeadline && Date.now() < deadline) {
          const prefetched = prefetchedStyles.get(piece.id);
          if (prefetched && !prefetched.ok) throw prefetched.error;
          const liveAllowedKinds = varied
            ? allowedKindsFor(piece, plan.purpose)
            : null;
          const liveAllowedSet: ReadonlySet<string> | null = liveAllowedKinds
            ? new Set<string>(liveAllowedKinds)
            : null;
          const candidates = prefetched?.references ?? [];
          let picked = candidates.find(
            (reference) =>
              !usedStyles.has(reference.id) &&
              (!liveAllowedSet ||
                !reference.kind ||
                liveAllowedSet.has(reference.kind)),
          );
          if (!picked && candidates.length > 0) {
            const fallback = await findStyleReferences({
              about: written.styleLook || plan.visual,
              limit: 8,
              exclude: [...usedStyles],
              ...(varied
                ? {
                    purpose: plan.purpose ?? undefined,
                    kinds: liveAllowedKinds ?? [],
                  }
                : {}),
            });
            picked = fallback.find(
              (reference) => !usedStyles.has(reference.id),
            );
          }
          if (picked) {
            styleReferenceId = picked.id;
            usedStyles.add(picked.id);
            const at = kinded.findIndex((entry) => entry.id === piece.id);
            if (at !== -1) kinded.splice(at, 1);
            kinded.push({
              id: piece.id,
              channel: piece.channel,
              date: piece.date,
              time: piece.time,
              kind: picked.kind,
            });
          }
        }
        const { imageTreatment, slideCount } = visualPlan(piece, written);
        const feedCopy =
          imageTreatment === "card" || imageTreatment === "photo"
            ? groundedFeedCopy(written.feedCopy, piece.draft || written.draft)
            : undefined;
        const lettered =
          styleReferenceId ||
          imageTreatment === "photo" ||
          imageTreatment === "card";
        const pictureKind =
          imageTreatment === "photo"
            ? "photographic scene"
            : imageTreatment === "card"
              ? "bold graphic"
              : picksPictures && styleReferenceId
                ? cmoNeighbourlyKind(
                    written.pictureKind,
                    piece,
                    strategy.calendar,
                    pictureKinds,
                  )
                : undefined;
        if (pictureKind) pictureKinds.set(piece.id, pictureKind);
        entries.push({
          ...pieceEntry(piece),
          visual: plan.visual,
          ...((plan.short || piece.shortFormat) &&
          written.visualFileIds === null
            ? {}
            : { visualFileIds: (written.visualFileIds ?? []).slice(0, 3) }),
          ...(plan.short ?? {}),
          ...(imageTreatment ? { imageTreatment } : {}),
          ...(feedCopy ? { feedCopy } : {}),
          ...(pictureKind ? { pictureKind } : {}),
          ...(slideCount && written.slides?.length
            ? { slides: written.slides.slice(0, slideCount) }
            : {}),
          ...(styleReferenceId ? { styleReferenceId } : {}),
          ...(lettered && written.headline
            ? { headline: written.headline.slice(0, 60) }
            : {}),
          ...(slideCount && lettered && written.slideHeadlines?.length
            ? {
                slideHeadlines: written.slideHeadlines
                  .slice(0, slideCount)
                  .map((line) => line.slice(0, 60)),
              }
            : {}),
        });
      }
      if (entries.length > 0) {
        if (Date.now() < deadline) {
          // One save for the chunk; a refusal there is retried piece by piece,
          // so one piece's problem never holds back the rest.
          try {
            await child(
              "save_strategy",
              {
                part: "pieces",
                strategy: { calendar: entries },
              },
              saveGuardsFor(entries),
            );
            advanceSavedRevisions(entries);
            for (const entry of entries) {
              recordParentVideo(entry);
              savedEntries.add(entry.id);
            }
          } catch {
            for (const entry of entries) {
              try {
                await child(
                  "save_strategy",
                  {
                    part: "pieces",
                    strategy: { calendar: [entry] },
                  },
                  saveGuardsFor([entry]),
                );
                advanceSavedRevisions([entry]);
                recordParentVideo(entry);
                savedEntries.add(entry.id);
              } catch (error) {
                refused.set(entry.id, {
                  draft: null,
                  reason: errorReason(error),
                  needsEntry: true,
                  needsDraft:
                    !savedDraftById.has(entry.id) &&
                    !byId.get(entry.id)?.draft?.trim(),
                });
              }
            }
          }
        } else {
          for (const entry of entries) droppedOnDeadlineIds.add(entry.id);
        }
      }
      const draftTargets = mine.flatMap((written) => {
        const piece = byId.get(written.id)!;
        if (refused.has(piece.id)) return [];
        const prior = repairRefusals?.get(piece.id);
        const draft = written.draft?.trim();
        if (!draft || (!prior?.needsDraft && piece.draft?.trim())) return [];
        if (
          prior?.mustChangeDraft &&
          prior.draft &&
          draft === prior.draft.trim()
        ) {
          return [];
        }
        return [{ piece, written, draft }];
      });
      if (draftTargets.length > 0) {
        if (Date.now() >= deadline) {
          for (const target of draftTargets) {
            droppedOnDeadlineIds.add(target.piece.id);
          }
        } else {
          // Pre-fetch SocialPost rows in parallel; `update_social_post` writes
          // stay sequential because `social.ts` verifies `monthSiblingsStamp`
          // inside a serializable transaction across sibling posts of the month.
          const prefetchedPosts = await mapWithConcurrency(
            draftTargets,
            POST_PREFETCH_CONCURRENCY,
            async ({ piece }) => {
              try {
                const post = await getSocialPost({
                  projectId: cuso.projectId,
                  postId: piece.id,
                  workspaceId: authorized.turn.workspaceId,
                });
                return { ok: true as const, post };
              } catch (error) {
                return { ok: false as const, error };
              }
            },
          );
          const harnessedTextById = new Map<
            string,
            { draft: string; firstComment: string | null }
          >();
          const textHarnessCandidates = draftTargets
            .map((target, index) => ({
              target,
              fetchedPost: prefetchedPosts[index]!,
            }))
            .filter(({ target, fetchedPost }) => {
              if (
                !fetchedPost.ok ||
                !isCmoTextPieceHarnessEligible(target.piece)
              ) {
                return false;
              }
              const expectedRev = expectedPostRevisions.get(target.piece.id);
              if (
                (sourceVersionId &&
                  fetchedPost.post.marketingStrategyId !== sourceVersionId) ||
                (expectedRev !== undefined &&
                  fetchedPost.post.revision !== expectedRev)
              ) {
                return false;
              }
              return true;
            });
          if (textHarnessCandidates.length > 0) {
            const brainFactLines = brandBrainFacts(brandBrain, strategy.offer);
            const recentXLines = saidForChannel(
              strategy.calendar.map((entry) =>
                savedDraftById.has(entry.id)
                  ? { ...entry, draft: savedDraftById.get(entry.id) }
                  : entry,
              ),
              "x",
            );
            await mapWithConcurrency(
              textHarnessCandidates,
              TEXT_HARNESS_CONCURRENCY,
              async ({ target: { piece, written, draft }, fetchedPost }) => {
                const remainingMs = deadline - Date.now();
                if (remainingMs < TEXT_HARNESS_MIN_BUDGET_MS) {
                  droppedOnDeadlineIds.add(piece.id);
                  return;
                }
                const post = fetchedPost.ok ? fetchedPost.post : null;
                if (!post) return;
                const postProvider = (
                  typeof post.provider === "string"
                    ? post.provider
                    : piece.channel
                )
                  .trim()
                  .toLowerCase();
                const postFormat =
                  typeof post.planning?.format === "string"
                    ? post.planning.format
                    : piece.format;
                const postThreadTexts = Array.isArray(post.threadParts)
                  ? post.threadParts.map((part) => part.text)
                  : [];
                const isOffer = offers.has(piece.id);
                const seedFirstComment =
                  written.firstComment?.trim() ||
                  (isOffer
                    ? cmoOfferDestination(
                        postProvider,
                        null,
                        editorial.destinations,
                        post.firstComment,
                      )
                    : cmoBriefFirstCommentUrl({
                        provider: postProvider,
                        brief: piece.brief,
                        isOffer,
                        brandWebsiteUrl: cuso.websiteUrl ?? null,
                      }));
                if (isOffer && !seedFirstComment) return;
                const captionLimit =
                  postProvider === "x" && !postThreadTexts.length
                    ? X_SINGLE_POST_TARGET
                    : isSocialPostProvider(postProvider)
                      ? socialPostTextLimit(
                          postProvider,
                          post.socialConnection?.subscriptionType ?? null,
                        )
                      : null;
                const repairReason = repairRefusals?.get(piece.id)?.reason;
                const verifiedFacts = [
                  piece.title,
                  piece.brief,
                  piece.claim,
                  piece.story,
                  isOffer ? seedFirstComment : null,
                  ...proof,
                  ...brainFactLines,
                ].filter((fact): fact is string => Boolean(fact?.trim()));
                let harnessed: Awaited<
                  ReturnType<typeof runTextPieceHarness>
                > | null = null;
                let failedSettledUsd = 0;
                try {
                  harnessed = await runTextPieceHarness({
                    brief:
                      [
                        slotFocus(piece),
                        piece.brief,
                        repairReason
                          ? `Repair requirement from earlier check: ${repairReason}`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" ") || piece.title,
                    channel: postProvider,
                    format: postFormat,
                    seedCopy: {
                      caption: draft,
                      ...(seedFirstComment
                        ? { firstComment: seedFirstComment }
                        : {}),
                    },
                    verifiedFacts,
                    recentPieces: [...recentXLines],
                    angle: piece.angle ?? null,
                    trendFormat: piece.trendFormat ?? null,
                    brand,
                    captionLimit,
                    requireFirstComment:
                      postFormat === "reply" ||
                      postFormat === "thread" ||
                      isOffer ||
                      postThreadTexts.length > 0,
                    ...(isOffer
                      ? {
                          offerNote: `Write one invitation that matches the approved page. Keep URLs out of the X post. Set firstComment to the exact URL ${seedFirstComment}`,
                        }
                      : {}),
                    timeoutMs: Math.min(
                      75_000,
                      Math.max(TEXT_HARNESS_MIN_BUDGET_MS, remainingMs - 8_000),
                    ),
                  });
                } catch (error) {
                  if (
                    error instanceof CreativeHarnessRunError ||
                    error instanceof CreativeHarnessBudgetError
                  ) {
                    failedSettledUsd = error.settledUsd;
                  }
                  emitCoreWarning(
                    {
                      operation: "cmo_month_writer",
                      sokoBot: { id: cuso.sokoBotId },
                    },
                    {
                      message:
                        "Text piece harness failed; kept month writer draft",
                      why: "runTextPieceHarness threw for a text-only X post",
                      fix: "Inspect pieceId and failure if this repeats across chunks.",
                    },
                    {
                      pieceId: piece.id,
                      failure: messageSafeErrorFields(error),
                    },
                  );
                }
                const settledUsd = harnessed?.settledUsd ?? failedSettledUsd;
                if (settledUsd > 0) {
                  try {
                    await chargeCheck(
                      input,
                      CREATIVE_HARNESS_MODEL_ID,
                      settledUsd,
                    );
                  } catch {
                    // Best-effort billing log; keep the harnessed copy.
                  }
                }
                if (harnessed) {
                  harnessedTextById.set(piece.id, {
                    draft: harnessed.caption,
                    firstComment: isOffer
                      ? written.firstComment
                      : harnessed.firstComment?.trim() || seedFirstComment,
                  });
                  recentXLines.push(harnessed.caption);
                }
              },
            );
          }
          for (let index = 0; index < draftTargets.length; index += 1) {
            if (Date.now() >= deadline) {
              for (
                let remaining = index;
                remaining < draftTargets.length;
                remaining += 1
              ) {
                droppedOnDeadlineIds.add(draftTargets[remaining]!.piece.id);
              }
              break;
            }
            const { piece, written, draft: rawDraft } = draftTargets[index]!;
            if (droppedOnDeadlineIds.has(piece.id)) continue;
            const harnessed = harnessedTextById.get(piece.id);
            const draft = harnessed?.draft ?? rawDraft;
            try {
              const fetchedPost = prefetchedPosts[index]!;
              if (!fetchedPost.ok) throw fetchedPost.error;
              const post = fetchedPost.post;
              const expectedRev = expectedPostRevisions.get(piece.id);
              if (
                (sourceVersionId &&
                  post.marketingStrategyId !== sourceVersionId) ||
                (expectedRev !== undefined && post.revision !== expectedRev)
              ) {
                throw new SokoBotRuntimeConflictError(
                  `Post ${piece.id} changed while pieces were being written; reread the latest month before writing drafts`,
                );
              }
              const postProvider =
                typeof post.provider === "string"
                  ? post.provider
                  : piece.channel;
              const briefFirstCommentUrl = cmoBriefFirstCommentUrl({
                provider: postProvider,
                brief: piece.brief,
                isOffer: offers.has(piece.id),
                brandWebsiteUrl: cuso.websiteUrl ?? null,
              });
              const writtenFirstComment =
                (harnessed
                  ? harnessed.firstComment
                  : written.firstComment?.trim()) ||
                briefFirstCommentUrl ||
                null;
              const effectiveFirstComment =
                writtenFirstComment ?? (post.firstComment?.trim() || null);
              const postThreadTexts = Array.isArray(post.threadParts)
                ? post.threadParts.map((part) => part.text)
                : [];
              const postFormat =
                typeof post.planning?.format === "string"
                  ? post.planning.format
                  : piece.format;
              const preflight = cmoWriterDraftPreflightProblems({
                provider: postProvider,
                format: postFormat,
                draft,
                headline: written.headline ?? piece.headline ?? null,
                firstComment: effectiveFirstComment,
                requiredFirstCommentUrl: briefFirstCommentUrl,
                threadTexts: postThreadTexts,
                neverSay: brand.voiceNeverSay,
                subscriptionType:
                  post.socialConnection?.subscriptionType ?? null,
                offerDestinations: offers.has(piece.id)
                  ? editorial.destinations
                  : undefined,
                brandWebsiteUrl: cuso.websiteUrl ?? null,
                angle: piece.angle ?? null,
                ...(cmoChecksPostFaults(botVersion)
                  ? { faultChecks: { brandName: brand.businessName } }
                  : {}),
              });
              const repeated = weeklyCopyProblem(
                { ...piece, draft },
                strategy.calendar.map((entry) =>
                  savedDraftById.has(entry.id)
                    ? { ...entry, draft: savedDraftById.get(entry.id) }
                    : entry,
                ),
              );
              if (repeated) preflight.push(repeated);
              const pitch = offers.has(piece.id)
                ? null
                : offPlanPitchProblem(draft, strategy.offer?.action);
              if (pitch) preflight.push(pitch);
              if (isCmoMemePiece(piece) && !memeLines(draft).length)
                preflight.push(
                  "Give the meme a buyer setup and punchline on separate lines.",
                );
              if (preflight.length > 0) {
                refused.set(piece.id, {
                  draft,
                  reason: preflight.join("\n"),
                  needsEntry: false,
                  needsDraft: true,
                });
                continue;
              }
              const draftRevision = expectedRev ?? post.revision;
              await child(
                "update_social_post",
                {
                  projectId: cuso.projectId,
                  postId: piece.id,
                  revision: draftRevision,
                  text: draft,
                  ...(writtenFirstComment
                    ? { firstComment: writtenFirstComment }
                    : {}),
                },
                sourceVersionId
                  ? { cmoBaseVersionId: sourceVersionId }
                  : undefined,
              );
              if (expectedRev !== undefined) {
                expectedPostRevisions.set(piece.id, draftRevision + 1);
              }
              savedDrafts.set(piece.id, draft);
              savedDraftById.set(piece.id, draft);
            } catch (error) {
              refused.set(piece.id, {
                draft,
                reason: errorReason(error),
                needsEntry: false,
                needsDraft: true,
              });
            }
          }
        }
      }
      droppedOnDeadline += droppedOnDeadlineIds.size;
      return { refused, savedEntries, savedDrafts };
    };

    const none = new Map<string, { draft: string | null; reason: string }>();
    const saidForChannel = (
      calendarEntries: readonly Pick<CmoCalendarEntry, "draft" | "channel">[],
      channel: string,
    ) => {
      const local = cmoSaidLines(calendarEntries, channel);
      const other = cmoSaidLines(
        calendarEntries.filter(
          (entry) =>
            entry.channel !== channel && weeklyFeedChannel(entry.channel),
        ),
      );
      return [...new Set([...local, ...other.slice(-12)])];
    };
    const refused = new Map<string, WriterRefusal>();
    getRefusedCount = () => refused.size;
    // Each chunk is saved as soon as it is written, one save at a time, so
    // the checks compare it with every piece saved before it.
    let saving = Promise.resolve();
    const saveInTurn = (
      results: readonly WrittenPiece[],
      allowedIds: ReadonlySet<string>,
    ) =>
      (saving = saving.then(async () => {
        const outcome = await save(results, allowedIds);
        for (const [id, why] of outcome.refused) refused.set(id, why);
      }));
    const primaryPieces = batch
      .filter((piece) => !piece.videoOf || parentVideos.has(piece.videoOf))
      .map(hydrateVideoChild);
    const childPieces = batch.filter((piece) =>
      Boolean(piece.videoOf && !parentVideos.has(piece.videoOf)),
    );
    const primaryChunks = cmoPrimaryWriterChunks(
      primaryPieces,
      botVersion,
      offers,
    );
    const singlePassSystems = new Map<SinglePassMode, string>();
    const singlePassSystem = (singlePass: SinglePassMode) => {
      const cached = singlePassSystems.get(singlePass);
      if (cached) return cached;
      const prompt = cmoWriterSystem({ ...systemInput, singlePass });
      singlePassSystems.set(singlePass, prompt);
      return prompt;
    };
    const totalChunks =
      primaryChunks.length +
      (childPieces.length > 0 ? cmoWriterChunks(childPieces).length : 0);
    const pieceChunkKey = new Map<string, number>();
    const chunkProofByKey = new Map<number, string[]>();
    const chunkSinglePassByKey = new Map<
      number,
      { singlePass: SinglePassMode; singlePassModel: string }
    >();
    const productContextOf = (chunk: readonly CmoPiece[]) =>
      formatChunkProductContext(chunk, productContext) || undefined;
    const approvedProofPoints = new Set(proof);
    const brandBrainContextOf = (chunk: readonly CmoPiece[]) =>
      selectBrandBrainFindingsForChunk(brain, chunk, undefined, {
        approvedProofPoints,
      }) || undefined;
    const groundChunk = (results: readonly WrittenPiece[]) =>
      results.map((item) => {
        const piece = byId.get(item.id);
        if (!piece) return item;
        const firstComment = offers.has(item.id)
          ? cmoOfferDestination(
              piece.channel,
              item.offerDestination,
              editorial.destinations,
              item.firstComment,
            )
          : item.firstComment;
        const dedupedIds = item.visualFileIds
          ? [...new Set(item.visualFileIds)]
          : null;
        const dedupedItem =
          dedupedIds !== null ? { ...item, visualFileIds: dedupedIds } : item;
        const ids = dedupedIds?.filter((id) => {
          const pic = picturesById.get(id);
          if (!pic) return false;
          if (cmoPieceIsVideo(piece) && (item.shortFormat ?? piece.shortFormat))
            return pic.kind === "photo" || pic.kind === "section";
          return (
            !picksPictures ||
            pic.kind === "photo" ||
            visualPlan(piece, dedupedItem).imageTreatment === "card"
          );
        });
        return {
          ...item,
          visualFileIds: ids ?? null,
          firstComment,
        };
      });
    const harnessVideoIds = new Set(readResult.activeVideoHarnessIds);
    for (const piece of readResult.strategyPieces) {
      if (
        piece.status !== "published" &&
        piece.status !== "skipped" &&
        piece.media.length === 0 &&
        isCmoShortVideoHarnessEligible(piece)
      ) {
        harnessVideoIds.add(piece.id);
      }
    }
    const selfChecks = cmoChecksPostFaults(botVersion);
    const selfCheckChunk = async (
      chunk: readonly CmoPiece[],
      results: readonly WrittenPiece[],
    ): Promise<WrittenPiece[]> => {
      if (!selfChecks || results.length === 0) return [...results];
      const checked = await selfCheckCmoWrittenPieces({
        pieces: results,
        contexts: chunk.map((piece) => ({
          id: piece.id,
          channel: piece.channel,
          format: piece.format,
          title: piece.title,
          brief: piece.brief,
          claim: piece.claim,
          visual: results.find((result) => result.id === piece.id)?.visual,
        })),
        sources: system,
        chunkSources: brandBrainContextOf(chunk),
        model: polishModel,
        request: modelRequestFor(polishModel),
        deadline,
        turnId: input.turnId,
        onCall: (call) =>
          chargeWriterCall(input, polishModel, call as never, "low"),
      });
      return checked.pieces;
    };
    const humanizeChunk = async (
      chunk: readonly CmoPiece[],
      results: readonly WrittenPiece[],
    ): Promise<WrittenPiece[]> => {
      const grounded = groundChunk(results);
      if (!editorialCraft || grounded.length === 0) return grounded;
      const toPolish = chunk.filter(
        (piece) =>
          !isCmoTextPieceHarnessEligible(piece) &&
          !(isCmoPieceHarnessEligible(piece) && piece.media.length === 0) &&
          !harnessVideoIds.has(piece.videoOf ?? piece.id),
      );
      if (!toPolish.length) return grounded;
      const writtenById = new Map(grounded.map((item) => [item.id, item]));
      const humanized = await humanizeCmoWrittenPieces({
        pieces: grounded,
        editorial,
        brandWebsiteUrl: cuso.websiteUrl ?? null,
        contexts: toPolish.map((piece) => {
          const written = writtenById.get(piece.id);
          const bestTournamentHook = (() => {
            const candidates = written?.hookCandidates ?? [];
            let bestText = "";
            let bestScore = -1;
            for (const rawCandidate of candidates) {
              const scoreMatch = rawCandidate.match(
                /\[(\d{1,2})\s*\/\s*12[^\]]*\]\s*(.+)/,
              );
              const score = scoreMatch ? Number(scoreMatch[1]) : 0;
              const text =
                (scoreMatch ? scoreMatch[2] : rawCandidate)?.trim() ?? "";
              if (text && score > bestScore) {
                bestScore = score;
                bestText = text;
              }
            }
            return bestText || undefined;
          })();
          const winningHook =
            bestTournamentHook ??
            (written?.draft
              ?.split(/\r?\n/)
              .map((line) => line.trim())
              .find((line) => line.length > 0)
              ?.slice(0, 140) ||
              undefined);
          return {
            id: piece.id,
            channel: piece.channel,
            format: piece.format,
            title: piece.title,
            brief: [slotFocus(piece), piece.brief].filter(Boolean).join(" "),
            approach: piece.approach,
            productContext: buildHumanizerProductContext(
              {
                ...piece,
                draft: written?.draft ?? piece.draft,
                script: written?.script ?? piece.script,
              },
              productContext,
            ),
            visualPlan: written
              ? JSON.stringify({
                  mode:
                    piece.imageTreatment ??
                    piece.shortFormat ??
                    visualPlan(piece, written).imageTreatment ??
                    written.shortFormat ??
                    piece.format,
                  scene: piece.visual ?? written.visual,
                  slides: piece.slides ?? written.slides,
                  headlines: piece.slideHeadlines ?? written.slideHeadlines,
                  references: written.visualFileIds?.map(
                    (id) => picturesById.get(id)?.kind,
                  ),
                })
              : undefined,
            formatBlueprint: formatForPiece(piece),
            hookOpener: hookOpenerForPiece(piece),
            winningHook,
            angle: piece.angle,
            isOffer: offers.has(piece.id),
            isTalkingVideo: cmoPieceIsTalking(piece),
          };
        }),
        businessName: cuso.businessName,
        voice: brain?.voice?.tone,
        ...(editorialSocialV38 ? { editorialSocialV38: true } : {}),
        model: polishModel,
        request: modelRequestFor(polishModel),
        deadline,
        turnId: input.turnId,
        onCall: (call) =>
          chargeWriterCall(input, polishModel, call as never, "low"),
      });
      return humanized.pieces;
    };
    chunksLaunched += primaryChunks.length;
    await Promise.all(
      primaryChunks.map(({ chunk, singlePass, singlePassModel }, index) => {
        const chunkIds = new Set(chunk.map((piece) => piece.id));
        const chunkLead = proofLeadForChunk(index, totalChunks);
        const channel = chunk[0]!.channel;
        const chunkModel = singlePassModel
          ? {
              modelId: singlePassModel,
              request: modelRequestFor(singlePassModel),
              reasoningEffort: "low" as const,
              chunkTimeoutMs: STRONG_MODEL_TIMEOUT_MS,
            }
          : chunkModelFor(channel);
        chunkProofByKey.set(index, chunkLead);
        if (singlePass && singlePassModel) {
          chunkSinglePassByKey.set(index, { singlePass, singlePassModel });
        }
        for (const piece of chunk) pieceChunkKey.set(piece.id, index);
        return writeChunkWithRetry(
          input,
          chunkModel.request,
          chunkModel.modelId,
          singlePass ? singlePassSystem(singlePass) : system,
          cmoChunkPrompt(
            chunk,
            failedMedia,
            none,
            chunkLead,
            saidForChannel(strategy.calendar, channel),
            {
              singlePass,
              writesShorts: shorts,
              ...(editorialSocialV38 ? { editorialSocialV38: true } : {}),
              skill: skillOf(channel, chunk),
              gtmGuidance: gtmGuidanceOf(channel),
              trendGuidance: trendGuidanceOf(channel),
              productContext: productContextOf(chunk),
              brandBrainContext: brandBrainContextOf(chunk),
              formatDirectives: formatDirectivesOf(chunk, singlePass),
              offers,
            },
          ),
          deadline,
          {
            reasoningEffort:
              !singlePassModel &&
              chunk.some(
                (piece) =>
                  !piece.videoOf &&
                  (cmoPieceIsVideo(piece) || cmoPieceIsTalking(piece)),
              )
                ? "high"
                : chunkModel.reasoningEffort,
            chunkTimeoutMs: chunkModel.chunkTimeoutMs,
          },
        )
          .then((results) =>
            singlePass ? groundChunk(results) : humanizeChunk(chunk, results),
          )
          .then((results) => selfCheckChunk(chunk, results))
          .catch(chunkFailed(input.turnId, recordChunkFailure))
          .then((results) => saveInTurn(results, chunkIds));
      }),
    );
    await saving;
    const readyChildPieces = childPieces.filter(
      (piece) => piece.videoOf && parentVideos.has(piece.videoOf),
    );
    if (readyChildPieces.length > 0 && Date.now() < deadline) {
      const childChunks = cmoWriterChunks(
        readyChildPieces.map(hydrateVideoChild),
      );
      chunksLaunched += childChunks.length;
      const phase2Calendar: readonly Pick<
        CmoCalendarEntry,
        "draft" | "channel"
      >[] =
        savedDraftById.size > 0
          ? [
              ...strategy.calendar,
              ...[...savedDraftById.entries()].map(([id, draft]) => ({
                draft,
                channel: byId.get(id)?.channel ?? "",
              })),
            ]
          : strategy.calendar;
      await Promise.all(
        childChunks.map((chunk, index) => {
          const chunkIds = new Set(chunk.map((piece) => piece.id));
          const chunkKey = primaryChunks.length + index;
          const chunkLead = proofLeadForChunk(chunkKey, totalChunks);
          const channel = chunk[0]!.channel;
          const chunkModel = chunkModelFor(channel);
          chunkProofByKey.set(chunkKey, chunkLead);
          for (const piece of chunk) pieceChunkKey.set(piece.id, chunkKey);
          return writeChunkWithRetry(
            input,
            chunkModel.request,
            chunkModel.modelId,
            system,
            cmoChunkPrompt(
              chunk,
              failedMedia,
              none,
              chunkLead,
              saidForChannel(phase2Calendar, channel),
              {
                writesShorts: shorts,
                ...(editorialSocialV38 ? { editorialSocialV38: true } : {}),
                skill: skillOf(channel, chunk),
                gtmGuidance: gtmGuidanceOf(channel),
                trendGuidance: trendGuidanceOf(channel),
                productContext: productContextOf(chunk),
                brandBrainContext: brandBrainContextOf(chunk),
                formatDirectives: formatDirectivesOf(chunk),
                offers,
              },
            ),
            deadline,
            {
              reasoningEffort: chunkModel.reasoningEffort,
              chunkTimeoutMs: chunkModel.chunkTimeoutMs,
            },
          )
            .then((results) => humanizeChunk(chunk, results))
            .then((results) => selfCheckChunk(chunk, results))
            .catch(chunkFailed(input.turnId, recordChunkFailure))
            .then((results) => saveInTurn(results, chunkIds));
        }),
      );
      await saving;
    }

    // The month's own checks over every draft, as save_strategy answers them
    // to Cuso: a repeated opening or phrase, a banned line, the same message
    // in other words. Scoped to this batch so earlier leftover problems cannot
    // starve later batches under MAX_DRAFT_PROBLEMS.
    const month = await read();
    const drafts =
      deadline - Date.now() > CHECKS_RESERVE_MS
        ? await cmoDraftProblems(month.strategy?.calendar ?? [], undefined, {
            only: batchIds,
          })
        : { problems: [], problemById: new Map<string, string>(), costUsd: 0 };
    await chargeCheck(input, EMBEDDING_MODEL, drafts.costUsd);
    const draftProblemsById = new Map<string, string>();
    if (drafts.problemById) {
      for (const [id, problem] of drafts.problemById) {
        if (batchIds.has(id) && !draftProblemsById.has(id)) {
          draftProblemsById.set(id, problem);
        }
      }
    }
    for (const problem of drafts.problems) {
      const id = cmoProblemPiece(problem, batchIds);
      if (id && !draftProblemsById.has(id)) draftProblemsById.set(id, problem);
    }
    for (const [id, problem] of draftProblemsById) {
      if (refused.has(id)) continue;
      const draft =
        month.strategy?.calendar.find((entry) => entry.id === id)?.draft ??
        null;
      refused.set(id, {
        draft,
        reason: problem,
        needsEntry: false,
        needsDraft: true,
        mustChangeDraft: true,
      });
    }

    // One repair round: the refused pieces again, each with its reason,
    // preserving original chunk proof lead and written openings while enough
    // deadline remains.
    if (refused.size > 0 && deadline - Date.now() > REPAIR_START_MS) {
      const again = batch
        .filter((piece) => refused.has(piece.id))
        .map(hydrateVideoChild);
      const repairCalendar = month.strategy?.calendar ?? strategy.calendar;
      const repairGroups = new Map<number, CmoPiece[]>();
      const ungrouped: CmoPiece[] = [];
      for (const piece of again) {
        const key = pieceChunkKey.get(piece.id);
        if (key === undefined) {
          ungrouped.push(piece);
        } else {
          repairGroups.set(key, [...(repairGroups.get(key) ?? []), piece]);
        }
      }
      const repairSpecs: {
        chunk: CmoPiece[];
        lead: string[];
        singlePass?: SinglePassMode;
        singlePassModel?: string;
      }[] = [
        ...[...repairGroups.entries()]
          .sort(([a], [b]) => a - b)
          .map(([key, chunk]) => {
            const single = editorialSocialV38
              ? chunkSinglePassByKey.get(key)
              : undefined;
            return {
              chunk,
              lead: chunkProofByKey.get(key) ?? [],
              ...(single
                ? {
                    singlePass: single.singlePass,
                    singlePassModel: single.singlePassModel,
                  }
                : {}),
            };
          }),
        ...cmoWriterChunks(ungrouped).map((chunk, index, list) => ({
          chunk,
          lead: proofLeadForChunk(index, list.length),
        })),
      ];
      chunksLaunched += repairSpecs.length;
      const repaired = await Promise.all(
        repairSpecs.map(({ chunk, lead, singlePass, singlePassModel }) => {
          const channel = chunk[0]!.channel;
          const preserveSinglePass = Boolean(
            editorialSocialV38 && singlePass && singlePassModel,
          );
          const chunkModel = preserveSinglePass
            ? {
                modelId: singlePassModel!,
                request: modelRequestFor(singlePassModel!),
                reasoningEffort: "medium" as const,
                chunkTimeoutMs: STRONG_MODEL_TIMEOUT_MS,
              }
            : chunkModelFor(channel);
          const captionOnlyIds = new Set(
            chunk
              .filter((piece) => {
                const prior = refused.get(piece.id);
                return Boolean(prior && !prior.needsEntry);
              })
              .map((piece) => piece.id),
          );
          return writeChunk(
            input,
            chunkModel.request,
            chunkModel.modelId,
            preserveSinglePass ? singlePassSystem(singlePass!) : system,
            cmoChunkPrompt(
              chunk,
              failedMedia,
              refused,
              lead,
              saidForChannel(repairCalendar, channel),
              {
                writesShorts: shorts,
                ...(preserveSinglePass ? { singlePass } : {}),
                ...(editorialSocialV38 ? { editorialSocialV38: true } : {}),
                ...(captionOnlyIds.size > 0 ? { captionOnlyIds } : {}),
                skill: skillOf(channel, chunk),
                gtmGuidance: gtmGuidanceOf(channel),
                trendGuidance: trendGuidanceOf(channel),
                productContext: productContextOf(chunk),
                brandBrainContext: brandBrainContextOf(chunk),
                formatDirectives: formatDirectivesOf(
                  chunk,
                  preserveSinglePass ? singlePass : undefined,
                ),
                offers,
              },
            ),
            deadline,
            {
              reasoningEffort: preserveSinglePass ? "medium" : "high",
              chunkTimeoutMs: chunkModel.chunkTimeoutMs,
            },
          )
            .catch(chunkFailed(input.turnId, recordChunkFailure))
            .then((results) => ({
              chunkIds: new Set(chunk.map((piece) => piece.id)),
              results: groundChunk(results),
            }));
        }),
      );
      const repairedDraftIds = new Set<string>();
      for (const { chunkIds, results } of repaired) {
        const still = await save(results, chunkIds, refused);
        for (const id of chunkIds) {
          const failed = still.refused.get(id);
          if (failed) {
            refused.set(id, failed);
            continue;
          }
          const prior = refused.get(id);
          if (!prior) continue;
          const entryOk = !prior.needsEntry || still.savedEntries.has(id);
          const draftOk = !prior.needsDraft || still.savedDrafts.has(id);
          if (entryOk && draftOk) {
            if (prior.mustChangeDraft) {
              repairedDraftIds.add(id);
            } else {
              refused.delete(id);
              repairedCount += 1;
            }
          }
        }
      }
      if (repairedDraftIds.size > 0) {
        if (deadline - Date.now() > CHECKS_RESERVE_MS) {
          const afterRepair = await read();
          const recheck = await cmoDraftProblems(
            afterRepair.strategy?.calendar ?? [],
            undefined,
            { only: repairedDraftIds },
          );
          await chargeCheck(input, EMBEDDING_MODEL, recheck.costUsd);
          const stillBroken = new Map<string, string>();
          if (recheck.problemById) {
            for (const [id, problem] of recheck.problemById) {
              if (repairedDraftIds.has(id) && !stillBroken.has(id)) {
                stillBroken.set(id, problem);
              }
            }
          }
          for (const problem of recheck.problems) {
            const id = cmoProblemPiece(problem, repairedDraftIds);
            if (id && !stillBroken.has(id)) stillBroken.set(id, problem);
          }
          for (const id of repairedDraftIds) {
            const problem = stillBroken.get(id);
            if (problem) {
              const draft =
                afterRepair.strategy?.calendar.find((entry) => entry.id === id)
                  ?.draft ?? null;
              refused.set(id, {
                draft,
                reason: problem,
                needsEntry: false,
                needsDraft: true,
                mustChangeDraft: true,
              });
            } else {
              refused.delete(id);
              repairedCount += 1;
            }
          }
        } else {
          for (const id of repairedDraftIds) {
            const prior = refused.get(id);
            const draft = savedDraftById.get(id) ?? prior?.draft ?? null;
            refused.set(id, {
              draft,
              reason: prior?.reason
                ? `${prior.reason} (repaired draft could not be rechecked before the call deadline; verify or rewrite it)`
                : "Repaired draft could not be rechecked before the call deadline; verify or rewrite it.",
              needsEntry: false,
              needsDraft: true,
              mustChangeDraft: true,
            });
          }
        }
      }
    }

    // Core schedules what was saved now, not at the next sync. Harness pictures
    // start here only while enough of this 300s invocation is left for one
    // (`CMO_CREATIVE_HARNESS_CHAIN_CUTOFF_MS`); otherwise the next sync starts them.
    const writerHarnessChain = { startedAtMs: startedAt };
    if (turnSnapshot?.entryIds) {
      await startCmoProduction(cuso.sokoBotId, {
        onlyForEntryIds: turnSnapshot.entryIds,
        harnessChain: writerHarnessChain,
      });
    } else {
      await startCmoProduction(cuso.sokoBotId, {
        harnessChain: writerHarnessChain,
      });
    }
    const afterReadResult = await read();
    const afterScopedPending = scopePending(afterReadResult);
    const after = cmoWriterPieces(afterScopedPending);
    const afterWriterIds = new Set(after.map((piece) => piece.id));
    const hasCusoPiecesAfterWrite = hasRemainingCusoPieces(
      afterReadResult,
      afterScopedPending,
      afterWriterIds,
    );
    const written = batch.filter(
      (piece) => !after.some((left) => left.id === piece.id),
    ).length;
    const blockedByParent = (piece: CmoPiece) =>
      Boolean(
        piece.videoOf &&
          (refused.has(piece.videoOf) ||
            (handedBack.has(piece.videoOf) &&
              !parentVideos.has(piece.videoOf)) ||
            (failedVisualParents.has(piece.videoOf) &&
              !parentVideos.has(piece.videoOf))),
      );
    const blocked = after.filter(
      (piece) =>
        !refused.has(piece.id) &&
        !handedBack.has(piece.id) &&
        blockedByParent(piece),
    );
    const left = after.filter(
      (piece) =>
        !refused.has(piece.id) &&
        !handedBack.has(piece.id) &&
        !blockedByParent(piece),
    ).length;
    summaryWritten = written;
    summaryLeft = left;
    // Nothing written and nothing refused: every chunk failed, which is ours.
    if (written === 0 && refused.size === 0 && left > 0) {
      summaryEmitted = true;
      emitCoreError(
        {
          operation: "cmo_month_writer",
          turn: { id: authorized.turn.id },
          project: { id: cuso.projectId },
        },
        {
          message: "Core's month writer wrote nothing",
          why: "Every chunk of a write_month_pieces call failed; no piece was refused",
          fix: "Look up the chunk warnings of this turn (failure) and fix the writer; the month waits until then.",
        },
        {
          alert: "cmo_month_writer_failed",
          ...writerSummaryFields({
            batch: batch.length,
            written,
            refused: 0,
            left,
          }),
        },
      );
      return {
        written,
        refused: [],
        left,
        next: "Core's writer failed on our side and wrote nothing; we are alerted. Do not call write_month_pieces again in this run. End the run with one sentence: the month is paused by a fault on our side.",
      };
    }
    emitWriterSummary({
      batch: batch.length,
      written,
      refused: refused.size,
      left,
    });
    return {
      written,
      // Ids first: a stored receipt over 16 KB keeps only this list whole.
      handedBack: [...refused.keys()],
      refused: [...refused].map(([id, why]) => ({
        id,
        title: byId.get(id)?.title ?? id,
        reason: why.reason,
      })),
      ...(blocked.length > 0
        ? {
            blocked: blocked.map((piece) => ({
              id: piece.id,
              title: piece.title,
              waitingOn: piece.videoOf!,
            })),
          }
        : {}),
      left,
      next:
        left > 0
          ? "Call write_month_pieces again for the rest; it skips the pieces it handed back."
          : refused.size > 0 || after.some((piece) => handedBack.has(piece.id))
            ? buildRefusedNextHint(
                blocked.length > 0,
                scopeIds === null || hasCusoPiecesAfterWrite,
              )
            : blocked.length > 0
              ? "Write the replacement visual for the parent video pieces listed in your brief (save_strategy part pieces), then call write_month_pieces again for the dependent video copies waiting on them, then report."
              : scopeIds !== null && !hasCusoPiecesAfterWrite
                ? "All scoped pieces are written. Report with report_update kind production and end with DONE:. Leave all other calendar entries untouched."
                : "Write the pieces your brief lists as yours, then report.",
    };
  } catch (error) {
    if (!summaryEmitted) {
      emitWriterSummary(
        {
          batch: summaryBatch,
          written: summaryWritten,
          refused: getRefusedCount(),
          left: summaryLeft,
        },
        { failure: messageSafeErrorFields(error) },
      );
    }
    throw error;
  }
}

const FIX_REFUSED = `Fix each refused piece yourself: the refused Social posts' words with update_social_posts, at most ${SOCIAL_POSTS_PER_BATCH} a call (revisions from get_social_post), and save_strategy part pieces for a visual or script.`;

/** The pieces this turn's earlier write_month_pieces calls handed back. */
async function handedBackThisTurn(turnId: string): Promise<Set<string>> {
  const calls = await prisma.sokoBotToolCall.findMany({
    where: { turnId, capability: "write_month_pieces", status: "COMPLETED" },
    select: { result: true },
  });
  return new Set(calls.flatMap((call) => cmoHandedBackIds(call.result)));
}

/** The piece ids a stored write_month_pieces receipt handed back. */
export function cmoHandedBackIds(result: unknown): string[] {
  const receipt = (result ?? {}) as { handedBack?: unknown; refused?: unknown };
  if (Array.isArray(receipt.handedBack))
    return receipt.handedBack.filter(
      (id): id is string => typeof id === "string",
    );
  return Array.isArray(receipt.refused)
    ? receipt.refused.flatMap((piece: { id?: unknown }) =>
        typeof piece?.id === "string" ? [piece.id] : [],
      )
    : [];
}

/** The fields a pieces save names a piece by, as the brief gives them. */
function pieceEntry(piece: CmoCalendarEntry): CmoCalendarEntry {
  return {
    id: piece.id,
    date: piece.date,
    ...(piece.time ? { time: piece.time } : {}),
    channel: piece.channel,
    format: piece.format,
    title: piece.title,
    status: piece.status,
  };
}
