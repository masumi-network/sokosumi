import type { CmoCalendarEntry, SocialPostPlanning } from "@sokosumi/soko-bot";
import {
  SOCIAL_POST_TEXT_LIMITS,
  type SocialPostProvider,
} from "@sokosumi/utils";

export function clipText(text: string, provider: string): string {
  return text
    .trim()
    .slice(0, SOCIAL_POST_TEXT_LIMITS[provider as SocialPostProvider] ?? 280);
}

function normalizePlaceholderPart(text: string): string {
  return text
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!?;:]+$/, "")
    .toLowerCase();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsWholePhrase(haystack: string, needle: string): boolean {
  if (haystack === needle) return true;
  if (needle.length < 4) return false;
  return new RegExp(
    `(?:^|[^\\p{L}\\p{N}])${escapeRegExp(needle)}(?:$|[^\\p{L}\\p{N}])`,
    "u",
  ).test(haystack);
}

/** Pre-enrichment placeholder format (`brief ?? title`) for legacy unwritten drafts. */
function legacyPlaceholderText(
  entry: Pick<CmoCalendarEntry, "brief" | "title">,
  provider: string,
): string {
  return clipText(entry.brief ?? entry.title, provider);
}

/**
 * Until a piece is written its text is the entry's brief (or title) enriched
 * with any non-duplicate claim, story, and hook so concrete proof survives
 * until async production finishes; a post whose text differs has its words.
 */
export function placeholderText(
  entry: Pick<CmoCalendarEntry, "brief" | "title"> &
    Partial<Pick<CmoCalendarEntry, "claim" | "story" | "hook">>,
  provider: string,
): string {
  const base = entry.brief?.trim() ? entry.brief : entry.title;
  const rawParts = [base, entry.claim, entry.story, entry.hook];
  const kept: { text: string; norm: string }[] = [];
  for (const raw of rawParts) {
    const text = raw?.trim() ?? "";
    if (!text) continue;
    const norm = normalizePlaceholderPart(text);
    if (kept.some((existing) => containsWholePhrase(existing.norm, norm))) {
      continue;
    }
    for (let i = kept.length - 1; i >= 0; i -= 1) {
      if (containsWholePhrase(norm, kept[i]!.norm)) {
        kept.splice(i, 1);
      }
    }
    kept.push({ text, norm });
  }
  return clipText(kept.map((part) => part.text).join("\n\n"), provider);
}

/** Whether a planned post's text is its words, not its placeholder. */
export function postWritten(
  post: { text: string; provider: string },
  planning: SocialPostPlanning | null | undefined,
): boolean {
  const title = planning?.title ?? post.text.slice(0, 80);
  const candidate = { ...planning, title };
  return (
    post.text.trim() !== "" &&
    post.text !== placeholderText(candidate, post.provider) &&
    post.text !== legacyPlaceholderText(candidate, post.provider)
  );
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
