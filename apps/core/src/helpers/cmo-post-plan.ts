import type { CmoCalendarEntry, SocialPostPlanning } from "@sokosumi/soko-bot";
import {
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
function legacyClipText(text: string, provider: string): string {
  return text
    .trim()
    .slice(0, SOCIAL_POST_TEXT_LIMITS[provider as SocialPostProvider] ?? 280);
}

function matchesPlaceholderValue(
  text: string,
  value: string | undefined,
  provider: string,
): boolean {
  if (value === undefined) return false;
  const trimmed = value.trim();
  if (trimmed === "") return false;
  return (
    text === trimmed ||
    text === clipText(trimmed, provider) ||
    text === legacyClipText(trimmed, provider)
  );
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
  if (matchesPlaceholderValue(post.text, planning.brief, post.provider)) {
    return false;
  }
  if (matchesPlaceholderValue(post.text, planning.title, post.provider)) {
    return false;
  }
  return true;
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
