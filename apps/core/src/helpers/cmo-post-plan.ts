import type { CmoCalendarEntry, SocialPostPlanning } from "@sokosumi/soko-bot";
import {
  clipSocialPostText,
  isSocialPostWritten,
  type SocialPostPlanningTextMeta,
  socialPostPlaceholderText,
} from "@sokosumi/utils";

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
