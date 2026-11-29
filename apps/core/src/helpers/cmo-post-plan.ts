import type { CmoCalendarEntry, SocialPostPlanning } from "@sokosumi/soko-bot";
import {
  SHORT_VIDEO_TEXT_FORMATS,
  SOCIAL_POST_TEXT_LIMITS,
  type SocialPostProvider,
  socialPostTextLength,
  socialPostTextLimit,
} from "@sokosumi/utils";

const CLIP_GRAPHEMES = new Intl.Segmenter("en", { granularity: "grapheme" });

export function clipText(
  text: string,
  provider: string,
  subscriptionType?: string | null,
): string {
  const trimmed = text.trim();
  const scoped = provider as SocialPostProvider;
  const limit =
    scoped in SOCIAL_POST_TEXT_LIMITS
      ? socialPostTextLimit(scoped, subscriptionType)
      : 280;
  if (scoped !== "x") {
    return trimmed.length <= limit
      ? trimmed
      : trimmed.slice(0, limit).toWellFormed();
  }
  if (socialPostTextLength("x", trimmed) <= limit) {
    return trimmed;
  }
  const graphemes = Array.from(
    CLIP_GRAPHEMES.segment(trimmed),
    ({ segment }) => segment,
  );
  let low = 0;
  let high = graphemes.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = graphemes.slice(0, mid).join("").trimEnd();
    if (socialPostTextLength("x", candidate) <= limit) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  let result = graphemes.slice(0, low).join("").trimEnd();
  while (low > 0 && socialPostTextLength("x", result) > limit) {
    low -= 1;
    result = graphemes.slice(0, low).join("").trimEnd();
  }
  return result;
}

/**
 * Until a piece is written its text is the entry's brief (or title); a post
 * whose text differs (or carries `textAuthored: true`) has its words.
 */
export function placeholderText(
  entry: Pick<CmoCalendarEntry, "brief" | "title">,
  provider: string,
): string {
  return clipText(entry.brief ?? entry.title, provider);
}

/** Legacy UTF-16 slice placeholder used before weighted X clipping. */
function legacyPlaceholderText(
  entry: Pick<CmoCalendarEntry, "brief" | "title">,
  provider: string,
): string {
  return (entry.brief ?? entry.title)
    .trim()
    .slice(0, SOCIAL_POST_TEXT_LIMITS[provider as SocialPostProvider] ?? 280);
}

export interface PostPlanningMeta {
  brief?: string;
  title?: string;
  textAuthored?: boolean;
}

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
  if (post.text.trim() === "") return false;
  if (!planning || planning.textAuthored === true) return true;
  if (planning.textAuthored === false) return false;
  const title = planning.title ?? post.text.slice(0, 80);
  const entry = { brief: planning.brief, title };
  return (
    post.text !== placeholderText(entry, post.provider) &&
    post.text !== legacyPlaceholderText(entry, post.provider) &&
    (planning.brief === undefined || post.text !== planning.brief.trim())
  );
}

function normalizedTrim(value: string | undefined): string {
  return value?.trim() ?? "";
}

function normalizedLower(value: string | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function normalizedStringList(values: readonly string[] | undefined): string[] {
  return (values ?? []).map((item) => item.trim());
}

function stringListEqual(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): boolean {
  const a = normalizedStringList(left);
  const b = normalizedStringList(right);
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

/** Whether a talking video's post now speaks other words, or with another presenter or voice. */
export function spokenChanged(
  before: SocialPostPlanning | null | undefined,
  after: Pick<SocialPostPlanning, "script" | "presenter" | "voice">,
): boolean {
  if (!before?.script?.trim()) return false;
  return (
    before.script.trim() !== after.script?.trim() ||
    normalizedLower(before.presenter) !== normalizedLower(after.presenter) ||
    normalizedLower(before.voice) !== normalizedLower(after.voice)
  );
}

/** Video render inputs shared between a parent video post and its `videoOf` copies. */
export type VideoRenderInputs = Pick<
  SocialPostPlanning,
  | "script"
  | "presenter"
  | "voice"
  | "shortFormat"
  | "hookLine"
  | "languageCode"
  | "visual"
  | "visualFileIds"
>;

function isShortVideoTextFormat(shortFormat: string | undefined): boolean {
  const normalized = normalizedTrim(shortFormat);
  return (
    normalized !== "" &&
    (SHORT_VIDEO_TEXT_FORMATS as readonly string[]).includes(normalized)
  );
}

/** Whether any video render input used by the media maker changed. */
export function videoInputsChanged(
  before: SocialPostPlanning | null | undefined,
  after: VideoRenderInputs,
): boolean {
  if (!before) return false;
  const beforeShortFormat = normalizedTrim(before.shortFormat);
  const afterShortFormat = normalizedTrim(after.shortFormat);
  if (beforeShortFormat !== afterShortFormat) return true;
  const textOnlyShort =
    isShortVideoTextFormat(beforeShortFormat) &&
    isShortVideoTextFormat(afterShortFormat);
  return (
    normalizedTrim(before.script) !== normalizedTrim(after.script) ||
    normalizedLower(before.presenter) !== normalizedLower(after.presenter) ||
    (!textOnlyShort &&
      (normalizedLower(before.voice) !== normalizedLower(after.voice) ||
        normalizedTrim(before.hookLine) !== normalizedTrim(after.hookLine) ||
        normalizedLower(before.languageCode) !==
          normalizedLower(after.languageCode))) ||
    normalizedTrim(before.visual) !== normalizedTrim(after.visual) ||
    !stringListEqual(before.visualFileIds, after.visualFileIds)
  );
}

/** Whether any image, carousel, or video render input used by the media maker changed. */
export function mediaInputsChanged(
  before: SocialPostPlanning | null | undefined,
  after: Pick<
    SocialPostPlanning,
    | "script"
    | "presenter"
    | "voice"
    | "shortFormat"
    | "hookLine"
    | "languageCode"
    | "visual"
    | "visualFileIds"
    | "styleReferenceId"
    | "pictureKind"
    | "headline"
    | "slides"
    | "slideHeadlines"
  >,
): boolean {
  if (!before) return false;
  return (
    videoInputsChanged(before, after) ||
    normalizedTrim(before.styleReferenceId) !==
      normalizedTrim(after.styleReferenceId) ||
    normalizedTrim(before.pictureKind) !== normalizedTrim(after.pictureKind) ||
    normalizedTrim(before.headline) !== normalizedTrim(after.headline) ||
    !stringListEqual(before.slides, after.slides) ||
    !stringListEqual(before.slideHeadlines, after.slideHeadlines)
  );
}
