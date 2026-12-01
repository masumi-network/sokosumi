export const TREND_PLATFORMS = [
  "tiktok",
  "instagram",
  "x",
  "linkedin",
  "youtube",
  "facebook",
  "meta_ads",
] as const;

export type TrendPlatform = (typeof TREND_PLATFORMS)[number];

export const TREND_TRANSCRIPT_PLATFORMS = [
  "tiktok",
  "instagram",
  "youtube",
] as const;

export type TrendTranscriptPlatform =
  (typeof TREND_TRANSCRIPT_PLATFORMS)[number];

export const TREND_POST_FORMATS = [
  "short_video",
  "long_video",
  "carousel",
  "image",
  "text",
  "thread",
  "ad",
] as const;

export type TrendPostFormat = (typeof TREND_POST_FORMATS)[number];

export const TREND_PROVIDER_IDS = [
  "youtube_official",
  "meta_ad_library",
  "scrapecreators",
  "apify",
] as const;

export type TrendProviderId = (typeof TREND_PROVIDER_IDS)[number];

export type TrendProviderErrorCode =
  | "not_configured"
  | "not_found"
  | "private_account"
  | "rate_limited"
  | "auth_failed"
  | "timeout"
  | "invalid_response"
  | "upstream_error"
  | "unsupported_platform";

export interface NormalizedTrendPost {
  externalPostId: string;
  postUrl: string;
  publishedAt: Date;
  format: TrendPostFormat;
  caption: string | null;
  thumbnailUrl: string | null;
  durationSec: number | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  adActiveDays: number | null;
  adEuReach: number | null;
}

export interface TrendAccountSnapshot {
  canonicalHandle: string;
  externalAccountId: string | null;
  displayName: string | null;
  profileUrl: string | null;
  followerCount: number | null;
}

export interface TrendFetchPostsInput {
  platform: TrendPlatform;
  handle: string;
  /** Optional platform-native account ID (for example a YouTube UC... ID). */
  externalAccountId?: string | null;
  /** Optional human-readable brand/account name (used by Meta Ad Library). */
  displayName?: string | null;
  /** Maximum posts requested; providers clamp to a safe range. */
  limit?: number;
  /** Optional lower bound on post publication/delivery time. */
  since?: Date;
}

export interface TrendFetchResult {
  provider: TrendProviderId;
  platform: TrendPlatform;
  account: TrendAccountSnapshot;
  posts: NormalizedTrendPost[];
  providerUnitsUsed: number;
}

export interface TrendTranscriptInput {
  platform: TrendTranscriptPlatform;
  postUrl: string;
  externalPostId?: string;
}

export interface TrendTranscriptResult {
  provider: TrendProviderId;
  transcript: string | null;
  providerUnitsUsed: number;
}

export interface TrendDataProvider {
  readonly id: TrendProviderId;
  readonly platforms: readonly TrendPlatform[];
  isConfigured(): boolean;
  fetchAccountPosts(input: TrendFetchPostsInput): Promise<TrendFetchResult>;
  fetchTranscript?(input: TrendTranscriptInput): Promise<TrendTranscriptResult>;
}

const PROVIDER_FAILURE_CODES: ReadonlySet<TrendProviderErrorCode> = new Set([
  "rate_limited",
  "auth_failed",
  "timeout",
  "invalid_response",
  "upstream_error",
]);

const RETRYABLE_CODES: ReadonlySet<TrendProviderErrorCode> = new Set([
  "rate_limited",
  "timeout",
  "upstream_error",
]);

export class TrendProviderError extends Error {
  readonly provider: TrendProviderId;
  readonly platform: TrendPlatform;
  readonly code: TrendProviderErrorCode;
  readonly status: number | null;
  readonly retryable: boolean;
  /** True when the error indicates an upstream provider failure rather than an account issue. */
  readonly providerFailure: boolean;

  constructor(options: {
    provider: TrendProviderId;
    platform: TrendPlatform;
    code: TrendProviderErrorCode;
    message: string;
    status?: number | null;
    retryable?: boolean;
    providerFailure?: boolean;
    cause?: unknown;
  }) {
    super(
      options.message,
      options.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = "TrendProviderError";
    this.provider = options.provider;
    this.platform = options.platform;
    this.code = options.code;
    this.status = options.status ?? null;
    this.retryable = options.retryable ?? RETRYABLE_CODES.has(options.code);
    this.providerFailure =
      options.providerFailure ?? PROVIDER_FAILURE_CODES.has(options.code);
  }
}

export function isProviderFailureError(error: unknown): boolean {
  if (error instanceof TrendProviderError) {
    return error.providerFailure;
  }
  return true;
}
