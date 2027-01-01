import type { Prisma } from "@sokosumi/database";
import {
  type CmoCalendarEntry,
  type SocialPostPlanning,
  socialPostHumanReviewSchema,
} from "@sokosumi/soko-bot";
import {
  CMO_CHANNELS,
  clipSocialPostText,
  isCmoShortVideoFormat,
  isCmoTalkingFormat,
  isSocialPostWritten,
  type SocialPostMediaRef,
  type SocialPostPlanningTextMeta,
  socialPostMediaKindForMime,
  socialPostPlaceholderText,
} from "@sokosumi/utils";
import { conflict } from "@/helpers/error";

export const CMO_MEDIA_HOLD_PREFIX = "Waiting for media. ";

export const HELD_FOR_REVIEW_MESSAGE =
  "Alexa is checking this post before it goes out.";

function humanReviewOf(planning: unknown) {
  return socialPostHumanReviewSchema.safeParse(
    (planning as { humanReview?: unknown } | null)?.humanReview,
  ).data;
}

/**
 * A post waits for a person until Alexa approves it: one she sent back to be
 * remade, and a video no cut of which passed Studio's review (its findings
 * stay on `humanReview` until she approves it or a new video is made). Until
 * then nothing schedules, approves or publishes it.
 */
export function heldForHumanReview(planning: unknown): boolean {
  return alexaAskedForRemake(planning) || heldReviewFindings(planning) !== null;
}

/** Alexa sent the post back: its remake is free and waits for her. */
export function alexaAskedForRemake(planning: unknown): boolean {
  return humanReviewOf(planning)?.status === "regenerating";
}

/** Alexa asked for a new picture only: the post's words are not to change. */
export function alexaAskedForPictureOnly(planning: unknown): boolean {
  const review = humanReviewOf(planning);
  return (
    review?.status === "regenerating" && review.requestedTarget === "visual"
  );
}

/** What Studio's review still found in a held video; null when not held. */
export function heldReviewFindings(planning: unknown): string[] | null {
  const review = humanReviewOf(planning);
  return review?.findings?.length && review.status !== "approved"
    ? review.findings
    : null;
}

/**
 * The review that holds a post for Alexa, to keep through a replan; null
 * when nothing holds it.
 */
export function heldHumanReview(planning: unknown) {
  return heldForHumanReview(planning)
    ? (humanReviewOf(planning) ?? null)
    : null;
}

/** Refuses to schedule, approve or publish a post that waits for Alexa. */
export function requireNotHeldForReview(post: { planning: unknown }): void {
  if (heldForHumanReview(post.planning))
    throw conflict(HELD_FOR_REVIEW_MESSAGE);
}

interface ChannelFormat {
  image: boolean;
  video?: boolean;
  slides?: readonly [number, number];
}

export function cmoPieceFormat(
  entry: Pick<CmoCalendarEntry, "channel" | "format">,
): ChannelFormat | undefined {
  const channels: Record<string, { formats: Record<string, ChannelFormat> }> =
    CMO_CHANNELS;
  return channels[entry.channel]?.formats[entry.format];
}

interface PlannedPost {
  marketingStrategyId: string | null;
  planning: Prisma.JsonValue;
  provider: string;
  publishedExternalId?: string | null;
}

export function commercialJobIdOf(planning: unknown): string | null {
  if (
    !planning ||
    typeof planning !== "object" ||
    !("commercialJobId" in planning)
  )
    return null;
  const id = planning.commercialJobId;
  return typeof id === "string" ? id.trim() || null : null;
}

export function requireCompatibleCmoPostProvider(
  post: PlannedPost,
  provider: string,
): void {
  const plan = post.planning;
  if (
    provider === post.provider ||
    !post.marketingStrategyId ||
    !plan ||
    typeof plan !== "object" ||
    Array.isArray(plan) ||
    typeof plan.format !== "string"
  )
    return;
  const format = plan.format;
  const before = cmoPieceFormat({ channel: post.provider, format });
  const after = cmoPieceFormat({ channel: provider, format });
  if (
    !after ||
    (before?.slides?.[0] ?? 0) > (after.slides?.[0] ?? 0) ||
    (after.slides &&
      Array.isArray(plan.slides) &&
      plan.slides.length > after.slides[1])
  )
    throw conflict(
      "This format isn’t available on that channel. Choose a compatible format first.",
    );
}

type SlidePlan = Pick<
  CmoCalendarEntry,
  "channel" | "format" | "slides" | "slideHeadlines"
>;

export function cmoSlideLimitProblem(entry: SlidePlan): string | null {
  const range = cmoPieceFormat(entry)?.slides;
  if (
    range &&
    Math.max(entry.slides?.length ?? 0, entry.slideHeadlines?.length ?? 0) >
      range[1]
  )
    return `${entry.channel} allows at most ${range[1]} slides for ${entry.format}.`;
  return null;
}

export function cleanCmoFormatChange<T extends { format: string }>(
  previous: { format: string } | null | undefined,
  next: T,
  provider: string,
): T {
  if (!previous || previous.format === next.format) return next;
  const format = cmoPieceFormat({ channel: provider, format: next.format });
  const result: T & Partial<SocialPostPlanning & CmoCalendarEntry> = {
    ...next,
  };
  delete result.humanReview;
  delete result.coAuthored;
  delete result.imageFileId;
  delete result.slideFileIds;
  if (!format?.slides) {
    delete result.slides;
    delete result.slideHeadlines;
  }
  if (!format?.image) {
    delete result.imageTreatment;
    delete result.feedCopy;
    delete result.headline;
    delete result.pictureKind;
    delete result.styleReferenceId;
  }
  if (!format?.video) {
    delete result.videoOf;
    delete result.videoOfTalking;
    if (!format?.image) {
      delete result.visual;
      delete result.visualFileIds;
    }
  }
  const talking = isCmoTalkingFormat(provider, next.format);
  const short = isCmoShortVideoFormat(provider, next.format);
  if (!result.videoOf && !short && !talking) {
    delete result.script;
    delete result.voice;
    delete result.languageCode;
    delete result.alsoOn;
  }
  if (!result.videoOf && !talking) delete result.presenter;
  if (!result.videoOf && !short) {
    delete result.shortFormat;
    delete result.hookLine;
  }
  return result;
}

interface MediaPlan {
  channel: string;
  format?: unknown;
  slides?: unknown;
  videoOf?: unknown;
  shortFormat?: unknown;
  script?: unknown;
  visual?: unknown;
}

interface MediaRequirement {
  kind: "video" | "image";
  count: number;
}

function mediaRequirement(plan: MediaPlan): MediaRequirement | null {
  const format = typeof plan.format === "string" ? plan.format : "";
  const spec = cmoPieceFormat({ channel: plan.channel, format });
  if (
    commercialJobIdOf(plan) ||
    spec?.video ||
    [
      "video",
      "reel",
      "short",
      "commercial",
      "talking_video",
      "feed_video",
      "wide_video",
    ].includes(format) ||
    plan.videoOf ||
    plan.shortFormat ||
    (typeof plan.script === "string" && plan.script.trim())
  )
    return { kind: "video", count: 1 };
  // Older plans may predate the channel limit. Only the slides Core can
  // produce are required, even before the plan is next saved.
  const range =
    spec?.slides ??
    (format === "images"
      ? CMO_CHANNELS.linkedin.formats.images.slides
      : undefined);
  const described = Array.isArray(plan.slides) ? plan.slides.length : 0;
  const slides = range
    ? Math.min(range[1], Math.max(range[0], described))
    : spec
      ? 0
      : Math.max(format === "carousel" ? 2 : 0, described);
  if (
    slides > 1 ||
    spec?.image ||
    format === "meme" ||
    (typeof plan.visual === "string" && plan.visual.trim())
  )
    return { kind: "image", count: Math.max(1, slides) };
  return null;
}

export function cmoFormatInvalidatesMedia(
  before: SocialPostPlanning | null | undefined,
  after: SocialPostPlanning,
  provider: string,
  media: readonly SocialPostMediaRef[],
): boolean {
  if (before?.format === after.format || !media.length) return false;
  const entry = { ...after, channel: provider };
  const required = mediaRequirement(entry);
  if (!required) return Boolean(before);
  if (required.count === 1 && media.length !== 1) return true;
  return cmoPieceAttachments(entry, media).length < required.count;
}

export function cmoMediaSlides(entry: MediaPlan): number {
  const count = mediaRequirement(entry)?.count ?? 0;
  return count > 1 ? count : 0;
}

export function cmoMediaSource(item: SocialPostMediaRef): string {
  return item.transformation?.original.pathname ?? item.pathname;
}

/** Keep the first publishing adaptation of each usable Drive source, in order. */
export function cmoPieceAttachments(
  entry: MediaPlan,
  media: readonly SocialPostMediaRef[],
): SocialPostMediaRef[] {
  const requirement = mediaRequirement(entry);
  const sources = new Set<string>();
  return media.filter((ref) => {
    if (
      requirement &&
      (ref.kind !== requirement.kind ||
        socialPostMediaKindForMime(ref.mimeType) !== requirement.kind)
    )
      return false;
    const source = cmoMediaSource(ref);
    if (!source || sources.has(source)) return false;
    sources.add(source);
    return true;
  });
}

export function cmoPieceMediaComplete(
  entry: MediaPlan,
  sources: readonly string[],
): boolean {
  const required = mediaRequirement(entry);
  return !required || new Set(sources).size >= required.count;
}

function plannedMedia(post: PlannedPost): MediaPlan | null {
  const plan = post.planning;
  if (
    (!post.marketingStrategyId && !commercialJobIdOf(plan)) ||
    (post.provider === "x" && post.publishedExternalId) ||
    !plan ||
    typeof plan !== "object" ||
    Array.isArray(plan)
  )
    return null;
  return { ...plan, channel: post.provider };
}

export function cmoPostMediaProgress(
  post: PlannedPost,
  media: readonly SocialPostMediaRef[],
): number {
  const entry = plannedMedia(post);
  return entry ? cmoPieceAttachments(entry, media).length : 0;
}

export function cmoPostMediaProblem(
  post: PlannedPost,
  media: readonly SocialPostMediaRef[],
): string | null {
  const entry = plannedMedia(post);
  if (!entry) return null;
  const requirement = mediaRequirement(entry);
  if (!requirement) return null;
  const sources = cmoPieceAttachments(entry, media).map(cmoMediaSource);
  if (cmoPieceMediaComplete(entry, sources)) return null;
  return requirement.count > 1
    ? `This post needs all ${requirement.count} slides. Try again when they’re attached.`
    : `Try again when the ${requirement.kind} is attached to this post.`;
}

export function requireCompleteCmoPostMedia(
  post: PlannedPost,
  media: readonly SocialPostMediaRef[],
): void {
  const problem = cmoPostMediaProblem(post, media);
  if (problem) throw conflict(problem);
}

export function clipText(
  text: string,
  provider: string,
  subscriptionType?: string | null,
): string {
  return clipSocialPostText(text, provider, subscriptionType);
}

/**
 * Until a piece is written its text is the entry's brief (or title); a post
 * whose text differs (or carries `textAuthored: true`) has its words.
 */
export function placeholderText(
  entry: Pick<CmoCalendarEntry, "brief" | "title">,
  provider: string,
): string {
  return socialPostPlaceholderText(entry, provider);
}

export type PostPlanningMeta = SocialPostPlanningTextMeta;

/** Extracts placeholder-comparison fields from stored `post.planning` JSON. */
export function planningMetaOf(raw: unknown): PostPlanningMeta | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const brief = typeof record.brief === "string" ? record.brief : undefined;
  const title = typeof record.title === "string" ? record.title : undefined;
  const textAuthored =
    typeof record.textAuthored === "boolean" ? record.textAuthored : undefined;
  if (
    brief === undefined &&
    title === undefined &&
    textAuthored === undefined
  ) {
    return null;
  }
  return { brief, title, textAuthored };
}

/** Whether a planned post's text is its words, not its placeholder. */
export function postWritten(
  post: { text: string; provider: string },
  planning: PostPlanningMeta | SocialPostPlanning | null | undefined,
): boolean {
  return isSocialPostWritten(post, planning);
}

/** Whether a talking video's post now speaks other words, or with another presenter or voice. */
export function spokenChanged(
  before: SocialPostPlanning | null | undefined,
  after: Pick<SocialPostPlanning, "script" | "presenter" | "voice">,
): boolean {
  if (!before?.script?.trim()) return false;
  return (
    before.script.trim() !== after.script?.trim() ||
    (before.presenter ?? "").toLowerCase() !==
      (after.presenter ?? "").toLowerCase() ||
    (before.voice ?? "").toLowerCase() !== (after.voice ?? "").toLowerCase()
  );
}
