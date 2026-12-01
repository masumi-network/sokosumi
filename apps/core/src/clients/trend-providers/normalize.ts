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
const URI_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:/i;
const IPV4_PATTERN = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const IPV6_LINK_LOCAL_PATTERN = /^fe[89ab][0-9a-f]:/;

/** PostgreSQL INT4 upper bound for `Int?`-backed columns. */
export const MAX_PG_INT32 = 2_147_483_647;

/** Maximum response JSON payload read from an upstream trend provider (5 MiB). */
export const MAX_PROVIDER_RESPONSE_BYTES = 5 * 1024 * 1024;

/** Maximum error JSON payload read from an upstream trend provider (64 KiB). */
export const MAX_PROVIDER_ERROR_BYTES = 64 * 1024;

/** Maximum length accepted for sanitized HTTP(S) URLs. */
export const MAX_SANITIZED_URL_LENGTH = 2_048;

/** Default clip length for sanitized upstream error messages. */
export const DEFAULT_ERROR_DETAIL_MAX_CHARS = 240;

export const PLATFORM_URL_HOSTS: Readonly<
  Record<TrendPlatform, readonly string[]>
> = {
  tiktok: ["tiktok.com", "www.tiktok.com", "m.tiktok.com"],
  instagram: ["instagram.com", "www.instagram.com", "m.instagram.com"],
  x: [
    "x.com",
    "www.x.com",
    "mobile.x.com",
    "twitter.com",
    "www.twitter.com",
    "mobile.twitter.com",
  ],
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
    "mbasic.facebook.com",
    "web.facebook.com",
    "fb.com",
    "www.fb.com",
  ],
  meta_ads: [
    "facebook.com",
    "www.facebook.com",
    "m.facebook.com",
    "mbasic.facebook.com",
    "web.facebook.com",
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

function normalizeHostname(hostname: string): string {
  let clean = hostname.toLowerCase();
  while (clean.endsWith(".")) {
    clean = clean.slice(0, -1);
  }
  return clean;
}

function isDisallowedHost(hostname: string): boolean {
  const clean = normalizeHostname(hostname);
  if (!clean) return true;
  if (
    clean === "localhost" ||
    clean.endsWith(".localhost") ||
    clean.endsWith(".local") ||
    clean.endsWith(".internal")
  ) {
    return true;
  }
  if (clean.startsWith("[") && clean.endsWith("]")) {
    const inner = clean.slice(1, -1);
    return (
      inner === "::1" ||
      inner === "::" ||
      IPV6_LINK_LOCAL_PATTERN.test(inner) ||
      inner.startsWith("fc") ||
      inner.startsWith("fd") ||
      inner.startsWith("::ffff:")
    );
  }
  // Reject single-label non-FQDN internal hostnames (e.g. "metadata", "redis").
  if (!clean.includes(".")) return true;

  const ipv4Match = IPV4_PATTERN.exec(clean);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    ) {
      return true;
    }
  }
  return false;
}

function hasForbiddenHandleChars(
  value: string,
  options: { allowSpaces?: boolean } = {},
): boolean {
  if (!value || value === "." || value === "..") return true;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (options.allowSpaces) {
      if (code < 0x20 || code === 0x7f) return true;
    } else if (code <= 0x20 || code === 0x7f) {
      return true;
    }
    const ch = value[i];
    if (
      ch === "%" ||
      ch === "/" ||
      ch === "\\" ||
      ch === "?" ||
      ch === "#" ||
      ch === ":"
    ) {
      return true;
    }
  }
  return false;
}

type PlatformUrlParseOutcome =
  | { kind: "not_url" }
  | { kind: "valid_url"; url: URL }
  | { kind: "rejected_url" };

function tryParsePlatformUrl(
  platform: TrendPlatform,
  raw: string,
): PlatformUrlParseOutcome {
  const allowedHosts = PLATFORM_URL_HOSTS[platform];

  if (URI_SCHEME_PATTERN.test(raw)) {
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      return { kind: "rejected_url" };
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { kind: "rejected_url" };
    }
    if (parsed.username !== "" || parsed.password !== "") {
      return { kind: "rejected_url" };
    }
    const host = normalizeHostname(parsed.hostname);
    if (!allowedHosts.includes(host)) {
      return { kind: "rejected_url" };
    }
    return { kind: "valid_url", url: parsed };
  }

  const lower = raw.toLowerCase();
  for (const host of allowedHosts) {
    if (lower.startsWith(`${host}/`) || lower.startsWith(`${host}?`)) {
      let parsed: URL;
      try {
        parsed = new URL(`https://${raw}`);
      } catch {
        return { kind: "rejected_url" };
      }
      if (parsed.username !== "" || parsed.password !== "") {
        return { kind: "rejected_url" };
      }
      if (!allowedHosts.includes(normalizeHostname(parsed.hostname))) {
        return { kind: "rejected_url" };
      }
      return { kind: "valid_url", url: parsed };
    }
  }

  return { kind: "not_url" };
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

export interface SanitizeHttpUrlOptions {
  allowedHosts?: readonly string[];
  httpsOnly?: boolean;
  maxLength?: number;
}

/**
 * Validates and normalizes an external HTTP(S) URL.
 * Rejects non-HTTP(S) schemes, embedded credentials, private/loopback/single-label
 * hosts, oversized URLs, and hosts outside an optional allowlist.
 */
export function sanitizeHttpUrl(
  raw: unknown,
  options: SanitizeHttpUrlOptions = {},
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const maxLength = options.maxLength ?? MAX_SANITIZED_URL_LENGTH;
  if (!trimmed || trimmed.length > maxLength) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  const validProtocol = options.httpsOnly
    ? parsed.protocol === "https:"
    : parsed.protocol === "http:" || parsed.protocol === "https:";
  if (!validProtocol) return null;
  if (parsed.username !== "" || parsed.password !== "") return null;

  const host = normalizeHostname(parsed.hostname);
  if (isDisallowedHost(host)) return null;

  if (options.allowedHosts) {
    const allowed = options.allowedHosts.some(
      (candidate) => normalizeHostname(candidate) === host,
    );
    if (!allowed) return null;
  }

  return parsed.toString();
}

/**
 * True when `value` looks like an official YouTube `UC...` channel ID.
 * Channel IDs are case-sensitive base64url strings and must not be lowercased.
 */
export function isYouTubeChannelId(value: string): boolean {
  return YOUTUBE_CHANNEL_ID_PATTERN.test(value.trim());
}

function validateSimpleSegment(segment: string): string {
  const clean = stripLeadingAt(segment);
  if (hasForbiddenHandleChars(clean)) return "";
  return clean.toLowerCase();
}

/**
 * Canonicalizes a user- or URL-supplied social handle into the key stored in
 * `TrendAccount.canonicalHandle`. Strictly O(n) with no backtracking regexes.
 *
 * - Validates URL inputs strictly against `PLATFORM_URL_HOSTS[platform]` and
 *   `http:`/`https:` (rejects non-HTTP schemes, credentials, mismatched hosts).
 * - Rejects path traversal (`.`, `..`) and control/special characters
 *   (`%`, `/`, `\`, `?`, `#`, `:`, whitespace).
 * - Preserves YouTube `UC...` channel ID casing.
 * - Preserves LinkedIn `company/<slug>` and `in/<slug>` prefixes.
 */
export function canonicalizeTrendHandle(
  platform: TrendPlatform,
  rawHandle: string,
): string {
  const trimmed = rawHandle.trim();
  if (!trimmed) return "";

  const urlOutcome = tryParsePlatformUrl(platform, trimmed);
  if (urlOutcome.kind === "rejected_url") {
    return "";
  }

  if (urlOutcome.kind === "valid_url") {
    const parsedUrl = urlOutcome.url;
    if (platform === "meta_ads") {
      const pageId = parsedUrl.searchParams.get("view_all_page_id")?.trim();
      if (pageId) {
        return hasForbiddenHandleChars(pageId) ? "" : pageId.toLowerCase();
      }
    }

    const rawSegments = parsedUrl.pathname.split("/").filter(Boolean);
    const segments: string[] = [];
    for (const rawSegment of rawSegments) {
      let decoded: string;
      try {
        decoded = decodeURIComponent(rawSegment).trim();
      } catch {
        return "";
      }
      if (hasForbiddenHandleChars(decoded)) return "";
      segments.push(decoded);
    }

    if (segments.length === 0) return "";

    if (platform === "linkedin") {
      const first = segments[0]?.toLowerCase();
      if ((first === "company" || first === "in") && segments[1]) {
        const slug = validateSimpleSegment(segments[1]);
        return slug ? `${first}/${slug}` : "";
      }
      return validateSimpleSegment(segments[0] ?? "");
    }

    if (platform === "youtube") {
      const first = segments[0] ?? "";
      const firstLower = first.toLowerCase();
      if (firstLower === "channel" && segments[1]) {
        const candidate = segments[1];
        if (hasForbiddenHandleChars(candidate)) return "";
        return isYouTubeChannelId(candidate)
          ? candidate
          : candidate.toLowerCase();
      }
      if ((firstLower === "c" || firstLower === "user") && segments[1]) {
        return validateSimpleSegment(segments[1]);
      }
      if (isYouTubeChannelId(first)) {
        return first;
      }
      return validateSimpleSegment(first);
    }

    if (platform === "facebook" || platform === "meta_ads") {
      const first = segments[0] ?? "";
      if (platform === "meta_ads" && first.toLowerCase() === "ads") {
        const query = parsedUrl.searchParams.get("q")?.trim();
        if (!query) return "";
        const collapsed = collapseSpaces(query);
        return hasForbiddenHandleChars(collapsed, { allowSpaces: true })
          ? ""
          : collapsed.toLowerCase();
      }
      if (first.toLowerCase() === "profile.php") {
        const profileId = parsedUrl.searchParams.get("id")?.trim();
        if (!profileId || hasForbiddenHandleChars(profileId)) return "";
        return profileId.toLowerCase();
      }
      if (first.toLowerCase() === "pages" && segments[1]) {
        return validateSimpleSegment(segments[2] ?? segments[1]);
      }
      return validateSimpleSegment(first);
    }

    return validateSimpleSegment(segments[0] ?? "");
  }

  // Bare handle input (not a URL): strip only trailing slashes.
  let cleaned = trimmed;
  while (cleaned.endsWith("/")) {
    cleaned = cleaned.slice(0, -1);
  }
  if (!cleaned) return "";

  if (platform === "linkedin") {
    const parts = cleaned.split("/");
    if (parts.length === 2) {
      const prefix = parts[0]?.toLowerCase();
      const slug = parts[1] ?? "";
      if (prefix === "company" || prefix === "in") {
        const cleanSlug = validateSimpleSegment(slug);
        return cleanSlug ? `${prefix}/${cleanSlug}` : "";
      }
      return "";
    }
    if (parts.length > 2) return "";
    return validateSimpleSegment(cleaned);
  }

  if (platform === "youtube") {
    const parts = cleaned.split("/");
    if (parts.length === 2 && parts[0]?.toLowerCase() === "channel") {
      const candidate = parts[1] ?? "";
      if (hasForbiddenHandleChars(candidate)) return "";
      return isYouTubeChannelId(candidate)
        ? candidate
        : candidate.toLowerCase();
    }
    if (parts.length > 1) return "";
    if (isYouTubeChannelId(cleaned)) return cleaned;
    return validateSimpleSegment(cleaned);
  }

  if (platform === "meta_ads") {
    const candidate = collapseSpaces(stripLeadingAt(cleaned));
    if (hasForbiddenHandleChars(candidate, { allowSpaces: true })) return "";
    return candidate.toLowerCase();
  }

  return validateSimpleSegment(cleaned);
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
 * Redacts active API secrets from an upstream error string, collapses
 * whitespace, and clips to `maxChars` (default 240).
 */
export function sanitizeErrorDetail(
  detail: string | undefined,
  secrets: readonly (string | undefined)[] = [],
  maxChars = DEFAULT_ERROR_DETAIL_MAX_CHARS,
): string | undefined {
  if (!detail) return undefined;
  let scrubbed = detail;
  for (const secret of secrets) {
    const token = secret?.trim();
    if (!token) continue;
    if (scrubbed.includes(token)) {
      scrubbed = scrubbed.split(token).join("[REDACTED]");
    }
    const encoded = encodeURIComponent(token);
    if (encoded !== token && scrubbed.includes(encoded)) {
      scrubbed = scrubbed.split(encoded).join("[REDACTED]");
    }
  }
  const collapsed = collapseSpaces(scrubbed);
  if (!collapsed) return undefined;
  return collapsed.length > maxChars ? collapsed.slice(0, maxChars) : collapsed;
}

/**
 * Parses a finite non-negative integer from a number or plain numeric string.
 * Missing, negative, NaN, Infinity, or malformed values return `null`.
 * Preserves values above 2^31-1 for `BigInt?`-backed columns (`views`, `adEuReach`, `followerCount`).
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
 * Parses a finite non-negative integer clamped to PostgreSQL `INT4` (`2_147_483_647`)
 * for `Int?`-backed columns (`likes`, `comments`, `shares`, `saves`, `durationSec`, `adActiveDays`).
 */
export function toNonNegativeInt32(value: unknown): number | null {
  const parsed = toNonNegativeInt(value);
  if (parsed === null) return null;
  return Math.min(parsed, MAX_PG_INT32);
}

/**
 * Parses ISO-8601 durations (e.g. `PT58S`, `PT1M30S`, `P1DT2H`) into seconds,
 * clamped to PostgreSQL `INT4`. Strictly linear regex; returns `null` when invalid.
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
  if (!Number.isFinite(total) || total < 0) return null;
  return Math.min(Math.round(total), MAX_PG_INT32);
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

/**
 * Reads and parses a JSON response body with a strict byte ceiling on both
 * `Content-Length` and the streamed body, canceling the stream on overflow.
 */
export async function readBoundedJson(
  response: Response,
  options: {
    maxBytes: number;
    provider: TrendProviderId;
    platform: TrendPlatform;
  },
): Promise<unknown> {
  const { maxBytes, provider, platform } = options;
  const declared = response.headers.get("content-length");
  if (declared !== null) {
    const declaredBytes = Number(declared);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new TrendProviderError({
        provider,
        platform,
        code: "invalid_response",
        status: response.status,
        retryable: false,
        providerFailure: true,
        message: `${provider} response exceeded maximum size (${maxBytes} bytes)`,
      });
    }
  }

  let text: string;
  if (response.body) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new TrendProviderError({
            provider,
            platform,
            code: "invalid_response",
            status: response.status,
            retryable: false,
            providerFailure: true,
            message: `${provider} response exceeded maximum size (${maxBytes} bytes)`,
          });
        }
        chunks.push(value);
      }
    } catch (error) {
      if (error instanceof TrendProviderError) throw error;
      throw normalizeFetchFailure({ provider, platform, error });
    }

    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    text = new TextDecoder().decode(merged);
  } else {
    try {
      text = await response.text();
    } catch (error) {
      throw normalizeFetchFailure({ provider, platform, error });
    }
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new TrendProviderError({
        provider,
        platform,
        code: "invalid_response",
        status: response.status,
        retryable: false,
        providerFailure: true,
        message: `${provider} response exceeded maximum size (${maxBytes} bytes)`,
      });
    }
  }

  try {
    return JSON.parse(text);
  } catch (error) {
    throw new TrendProviderError({
      provider,
      platform,
      code: "invalid_response",
      status: response.status,
      retryable: false,
      providerFailure: true,
      message: `${provider} returned invalid JSON`,
      cause: error,
    });
  }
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
