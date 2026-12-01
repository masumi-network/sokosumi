import {
  type NormalizedTrendPost,
  type TrendPlatform,
  TrendProviderError,
  type TrendProviderId,
} from "./types.js";

const DEFAULT_CAPTION_MAX_CHARS = 4_000;
const MIN_VALID_YEAR_MS = Date.UTC(1995, 0, 1);
const MAX_VALID_YEAR_MS = Date.UTC(2100, 0, 1);
const PLAIN_NUMBER_PATTERN = /^\d+(?:\.\d+)?$/;
const ISO_DURATION_PATTERN =
  /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/;
const YOUTUBE_CHANNEL_ID_PATTERN = /^UC[A-Za-z0-9_-]{16,32}$/;

const PLATFORM_URL_HOSTS: Record<TrendPlatform, readonly string[]> = {
  tiktok: ["tiktok.com", "www.tiktok.com", "m.tiktok.com"],
  instagram: ["instagram.com", "www.instagram.com", "m.instagram.com"],
  x: ["x.com", "www.x.com", "twitter.com", "www.twitter.com", "mobile.x.com"],
  linkedin: ["linkedin.com", "www.linkedin.com", "m.linkedin.com"],
  youtube: [
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "youtu.be",
    "www.youtu.be",
  ],
  facebook: [
    "facebook.com",
    "www.facebook.com",
    "m.facebook.com",
    "fb.com",
    "www.fb.com",
  ],
  meta_ads: [
    "facebook.com",
    "www.facebook.com",
    "m.facebook.com",
    "fb.com",
    "www.fb.com",
  ],
};

function stripLeadingAt(value: string): string {
  let start = 0;
  while (start < value.length && value[start] === "@") {
    start += 1;
  }
  return value.slice(start);
}

function tryParsePlatformUrl(platform: TrendPlatform, raw: string): URL | null {
  const lower = raw.toLowerCase();
  if (lower.startsWith("http://") || lower.startsWith("https://")) {
    try {
      return new URL(raw);
    } catch {
      return null;
    }
  }
  const hosts = PLATFORM_URL_HOSTS[platform];
  for (const host of hosts) {
    if (lower.startsWith(`${host}/`)) {
      try {
        return new URL(`https://${raw}`);
      } catch {
        return null;
      }
    }
  }
  return null;
}

function collapseSpaces(value: string): string {
  let out = "";
  let prevSpace = false;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    const isSpace = ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
    if (isSpace) {
      if (!prevSpace && out.length > 0) {
        out += " ";
      }
      prevSpace = true;
    } else {
      out += ch;
      prevSpace = false;
    }
  }
  return out.endsWith(" ") ? out.slice(0, -1) : out;
}

/**
 * True when `value` looks like an official YouTube `UC...` channel ID.
 * Channel IDs are case-sensitive base64url strings and must not be lowercased.
 */
export function isYouTubeChannelId(value: string): boolean {
  return YOUTUBE_CHANNEL_ID_PATTERN.test(value.trim());
}

/**
 * Canonicalizes a user- or URL-supplied social handle into the key stored in
 * `TrendAccount.canonicalHandle`. Strictly O(n) with no backtracking regexes.
 *
 * - Strips URL prefixes, query strings, fragments, leading `@`, trailing `/`.
 * - Preserves YouTube `UC...` channel ID casing.
 * - Preserves LinkedIn `company/<slug>` and `in/<slug>` prefixes when given so
 *   providers know whether to query company or personal profile endpoints.
 */
export function canonicalizeTrendHandle(
  platform: TrendPlatform,
  rawHandle: string,
): string {
  const trimmed = rawHandle.trim();
  if (!trimmed) return "";

  const parsedUrl = tryParsePlatformUrl(platform, trimmed);
  if (parsedUrl) {
    if (platform === "meta_ads") {
      const pageId = parsedUrl.searchParams.get("view_all_page_id")?.trim();
      if (pageId) return pageId.toLowerCase();
    }

    const segments = parsedUrl.pathname
      .split("/")
      .map((segment) => {
        try {
          return decodeURIComponent(segment).trim();
        } catch {
          return segment.trim();
        }
      })
      .filter(Boolean);

    if (segments.length === 0) return "";

    if (platform === "linkedin") {
      const first = segments[0]?.toLowerCase();
      if ((first === "company" || first === "in") && segments[1]) {
        return `${first}/${stripLeadingAt(segments[1]).toLowerCase()}`;
      }
      return stripLeadingAt(segments[0] ?? "").toLowerCase();
    }

    if (platform === "youtube") {
      const first = segments[0] ?? "";
      const firstLower = first.toLowerCase();
      if (firstLower === "channel" && segments[1]) {
        const candidate = segments[1];
        return isYouTubeChannelId(candidate)
          ? candidate
          : candidate.toLowerCase();
      }
      if ((firstLower === "c" || firstLower === "user") && segments[1]) {
        return stripLeadingAt(segments[1]).toLowerCase();
      }
      if (isYouTubeChannelId(first)) {
        return first;
      }
      return stripLeadingAt(first).toLowerCase();
    }

    if (platform === "facebook" || platform === "meta_ads") {
      const first = segments[0] ?? "";
      if (platform === "meta_ads" && first.toLowerCase() === "ads") {
        const query = parsedUrl.searchParams.get("q")?.trim();
        return query ? collapseSpaces(query).toLowerCase() : "";
      }
      if (first.toLowerCase() === "profile.php") {
        const profileId = parsedUrl.searchParams.get("id")?.trim();
        if (profileId) return profileId.toLowerCase();
      }
      if (first.toLowerCase() === "pages" && segments[1]) {
        return stripLeadingAt(segments[2] ?? segments[1]).toLowerCase();
      }
      return stripLeadingAt(first).toLowerCase();
    }

    return stripLeadingAt(segments[0] ?? "").toLowerCase();
  }

  // Strip query/fragment if passed without scheme (e.g. "@handle?ref=1").
  const queryIdx = trimmed.indexOf("?");
  const hashIdx = trimmed.indexOf("#");
  let cutoff = trimmed.length;
  if (queryIdx !== -1 && queryIdx < cutoff) cutoff = queryIdx;
  if (hashIdx !== -1 && hashIdx < cutoff) cutoff = hashIdx;
  let cleaned = trimmed.slice(0, cutoff).trim();

  // Strip leading and trailing slashes cleanly.
  while (cleaned.startsWith("/")) cleaned = cleaned.slice(1);
  while (cleaned.endsWith("/")) cleaned = cleaned.slice(0, -1);

  if (platform === "linkedin") {
    const parts = cleaned.split("/").filter(Boolean);
    const firstLower = parts[0]?.toLowerCase();
    if ((firstLower === "company" || firstLower === "in") && parts[1]) {
      return `${firstLower}/${stripLeadingAt(parts[1]).toLowerCase()}`;
    }
    return stripLeadingAt(parts[0] ?? "").toLowerCase();
  }

  if (platform === "youtube") {
    const parts = cleaned.split("/").filter(Boolean);
    const first = parts[0] ?? "";
    if (first.toLowerCase() === "channel" && parts[1]) {
      return isYouTubeChannelId(parts[1]) ? parts[1] : parts[1].toLowerCase();
    }
    if (isYouTubeChannelId(first)) {
      return first;
    }
    return stripLeadingAt(first).toLowerCase();
  }

  if (platform === "meta_ads") {
    return collapseSpaces(stripLeadingAt(cleaned)).toLowerCase();
  }

  const slashIdx = cleaned.indexOf("/");
  const token = slashIdx === -1 ? cleaned : cleaned.slice(0, slashIdx);
  return stripLeadingAt(token).toLowerCase();
}

export function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function clipCaption(
  value: unknown,
  maxChars = DEFAULT_CAPTION_MAX_CHARS,
): string | null {
  const text = nonEmptyString(value);
  if (!text) return null;
  return text.length > maxChars ? text.slice(0, maxChars) : text;
}

/**
 * Parses a finite non-negative integer from a number or plain numeric string.
 * Missing, negative, NaN, Infinity, or malformed values return `null`.
 */
export function toNonNegativeInt(value: unknown): number | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) return null;
    const rounded = Math.round(value);
    return Number.isSafeInteger(rounded) ? rounded : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!PLAIN_NUMBER_PATTERN.test(trimmed)) return null;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 0) return null;
    const rounded = Math.round(parsed);
    return Number.isSafeInteger(rounded) ? rounded : null;
  }
  return null;
}

/**
 * Parses ISO-8601 durations (e.g. `PT58S`, `PT1M30S`, `P1DT2H`) into seconds.
 * Strictly linear regex; returns `null` when missing or malformed.
 */
export function parseIsoDurationSec(value: unknown): number | null {
  const text = nonEmptyString(value);
  if (!text) return null;
  const match = ISO_DURATION_PATTERN.exec(text);
  if (!match) return null;
  const [, daysStr, hoursStr, minutesStr, secondsStr] = match;
  if (!daysStr && !hoursStr && !minutesStr && !secondsStr) {
    return null;
  }
  const days = daysStr ? Number(daysStr) : 0;
  const hours = hoursStr ? Number(hoursStr) : 0;
  const minutes = minutesStr ? Number(minutesStr) : 0;
  const seconds = secondsStr ? Number(secondsStr) : 0;
  const total = days * 86_400 + hours * 3_600 + minutes * 60 + seconds;
  return Number.isSafeInteger(total) && total >= 0 ? total : null;
}

/**
 * Parses Dates from ISO/RFC strings, Unix seconds, or Unix milliseconds.
 * Rejects invalid dates or out-of-range timestamps.
 */
export function parseFlexibleDate(value: unknown): Date | null {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) &&
      ms >= MIN_VALID_YEAR_MS &&
      ms <= MAX_VALID_YEAR_MS
      ? value
      : null;
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return null;
    const ms = value >= 1e11 ? value : value * 1_000;
    if (ms < MIN_VALID_YEAR_MS || ms > MAX_VALID_YEAR_MS) return null;
    return new Date(ms);
  }

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (PLAIN_NUMBER_PATTERN.test(trimmed)) {
      return parseFlexibleDate(Number(trimmed));
    }
    const parsedMs = Date.parse(trimmed);
    if (
      !Number.isFinite(parsedMs) ||
      parsedMs < MIN_VALID_YEAR_MS ||
      parsedMs > MAX_VALID_YEAR_MS
    ) {
      return null;
    }
    return new Date(parsedMs);
  }

  return null;
}

export function clampLimit(
  limit: number | undefined,
  defaultLimit: number,
  maxLimit: number,
): number {
  if (limit === undefined || !Number.isFinite(limit)) return defaultLimit;
  const int = Math.trunc(limit);
  if (int < 1) return 1;
  return Math.min(int, maxLimit);
}

/**
 * Deduplicates posts by `externalPostId`, applies optional `since` filter,
 * sorts newest-first, and enforces `limit`.
 */
export function finalizeNormalizedPosts(
  posts: readonly NormalizedTrendPost[],
  options: { since?: Date; limit: number },
): NormalizedTrendPost[] {
  const sinceMs = options.since?.getTime();
  const seen = new Set<string>();
  const kept: NormalizedTrendPost[] = [];

  for (const post of posts) {
    if (seen.has(post.externalPostId)) continue;
    if (sinceMs !== undefined && post.publishedAt.getTime() < sinceMs) continue;
    seen.add(post.externalPostId);
    kept.push(post);
  }

  kept.sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime());
  return kept.slice(0, options.limit);
}

export function isAbortOrTimeoutError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("name" in error)) {
    return false;
  }
  return error.name === "TimeoutError" || error.name === "AbortError";
}

export function classifyHttpStatusError(options: {
  provider: TrendProviderId;
  platform: TrendPlatform;
  status: number;
  detail?: string;
}): TrendProviderError {
  const { provider, platform, status, detail } = options;
  const suffix = detail ? `: ${detail}` : "";

  if (status === 404) {
    return new TrendProviderError({
      provider,
      platform,
      code: "not_found",
      status,
      retryable: false,
      providerFailure: false,
      message: `${provider} reported account not found (${status})${suffix}`,
    });
  }
  if (status === 429) {
    return new TrendProviderError({
      provider,
      platform,
      code: "rate_limited",
      status,
      retryable: true,
      providerFailure: true,
      message: `${provider} rate limited request (${status})${suffix}`,
    });
  }
  if (status === 401 || status === 403) {
    return new TrendProviderError({
      provider,
      platform,
      code: "auth_failed",
      status,
      retryable: false,
      providerFailure: true,
      message: `${provider} rejected credentials or permissions (${status})${suffix}`,
    });
  }
  return new TrendProviderError({
    provider,
    platform,
    code: "upstream_error",
    status,
    retryable: status >= 500,
    providerFailure: true,
    message: `${provider} upstream request failed (${status})${suffix}`,
  });
}

export function normalizeFetchFailure(options: {
  provider: TrendProviderId;
  platform: TrendPlatform;
  error: unknown;
}): TrendProviderError {
  if (options.error instanceof TrendProviderError) {
    return options.error;
  }
  if (isAbortOrTimeoutError(options.error)) {
    return new TrendProviderError({
      provider: options.provider,
      platform: options.platform,
      code: "timeout",
      status: null,
      retryable: true,
      providerFailure: true,
      message: `${options.provider} request timed out`,
      cause: options.error,
    });
  }
  return new TrendProviderError({
    provider: options.provider,
    platform: options.platform,
    code: "upstream_error",
    status: null,
    retryable: true,
    providerFailure: true,
    message: `${options.provider} request failed due to a network error`,
    cause: options.error,
  });
}
