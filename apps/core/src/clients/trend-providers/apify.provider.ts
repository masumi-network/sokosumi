import { z } from "zod";

import { getEnv } from "@/config/env";

import {
  canonicalizeTrendHandle,
  clampLimit,
  classifyHttpStatusError,
  clipCaption,
  finalizeNormalizedPosts,
  MAX_PG_INT32,
  MAX_PROVIDER_ERROR_BYTES,
  MAX_PROVIDER_RESPONSE_BYTES,
  nonEmptyString,
  normalizeFetchFailure,
  PLATFORM_URL_HOSTS,
  parseFlexibleDate,
  readBoundedJson,
  sanitizeErrorDetail,
  sanitizeHttpUrl,
  toNonNegativeInt,
  toNonNegativeInt32,
} from "./normalize.js";
import {
  type NormalizedTrendPost,
  type TrendAccountSnapshot,
  type TrendDataProvider,
  type TrendFetchPostsInput,
  type TrendFetchResult,
  type TrendPlatform,
  type TrendPostFormat,
  TrendProviderError,
} from "./types.js";

const APIFY_BASE_URL = "https://api.apify.com/v2";
const APIFY_TIMEOUT_MS = 25_000;
const APIFY_RUN_TIMEOUT_SEC = 20;
const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;

const APIFY_PLATFORMS = [
  "tiktok",
  "instagram",
  "x",
  "linkedin",
  "facebook",
] as const;

export type ApifyTrendPlatform = (typeof APIFY_PLATFORMS)[number];

export const DEFAULT_APIFY_ACTOR_IDS: Record<ApifyTrendPlatform, string> = {
  tiktok: "clockworks~tiktok-scraper",
  instagram: "apify~instagram-scraper",
  x: "apidojo~tweet-scraper",
  linkedin: "curious_coder~linkedin-post-search-scraper",
  facebook: "apify~facebook-posts-scraper",
};

const numLikeSchema = z.union([z.number(), z.string()]).nullable().optional();
const dateLikeSchema = z.union([z.number(), z.string()]).nullable().optional();
const idLikeSchema = z.union([z.string(), z.number()]).nullable().optional();

const apifyDatasetItemSchema = z
  .object({
    id: idLikeSchema,
    postId: idLikeSchema,
    shortCode: z.string().nullable().optional(),
    urn: z.string().nullable().optional(),
    url: z.string().nullable().optional(),
    webVideoUrl: z.string().nullable().optional(),
    permalink: z.string().nullable().optional(),
    timestamp: dateLikeSchema,
    createTime: dateLikeSchema,
    createTimeISO: dateLikeSchema,
    createdAt: dateLikeSchema,
    publishedAt: dateLikeSchema,
    time: dateLikeSchema,
    type: z.string().nullable().optional(),
    mediaType: z.string().nullable().optional(),
    isVideo: z.boolean().nullable().optional(),
    caption: z.string().nullable().optional(),
    text: z.string().nullable().optional(),
    fullText: z.string().nullable().optional(),
    thumbnailUrl: z.string().nullable().optional(),
    displayUrl: z.string().nullable().optional(),
    duration: numLikeSchema,
    videoDuration: numLikeSchema,
    playCount: numLikeSchema,
    videoPlayCount: numLikeSchema,
    videoViewCount: numLikeSchema,
    viewCount: numLikeSchema,
    views: numLikeSchema,
    diggCount: numLikeSchema,
    likesCount: numLikeSchema,
    likeCount: numLikeSchema,
    likes: numLikeSchema,
    commentCount: numLikeSchema,
    commentsCount: numLikeSchema,
    replyCount: numLikeSchema,
    comments: numLikeSchema,
    shareCount: numLikeSchema,
    sharesCount: numLikeSchema,
    retweetCount: numLikeSchema,
    quoteCount: numLikeSchema,
    repostsCount: numLikeSchema,
    shares: numLikeSchema,
    collectCount: numLikeSchema,
    bookmarkCount: numLikeSchema,
    savesCount: numLikeSchema,
    saves: numLikeSchema,
    authorMeta: z
      .object({
        id: idLikeSchema,
        name: z.string().nullable().optional(),
        nickName: z.string().nullable().optional(),
        fans: numLikeSchema,
      })
      .passthrough()
      .nullable()
      .optional(),
    author: z
      .object({
        id: idLikeSchema,
        name: z.string().nullable().optional(),
        followers: numLikeSchema,
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();

const apifyDatasetResponseSchema = z.array(apifyDatasetItemSchema);

const apifyErrorEnvelopeSchema = z
  .object({
    error: z
      .object({
        type: z.string().optional(),
        message: z.string().optional(),
      })
      .optional(),
  })
  .passthrough();

function idToString(value: string | number | null | undefined): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return nonEmptyString(value);
}

function isApifyPlatform(
  platform: TrendPlatform,
): platform is ApifyTrendPlatform {
  return (APIFY_PLATFORMS as readonly string[]).includes(platform);
}

function buildProfileUrl(platform: ApifyTrendPlatform, handle: string): string {
  switch (platform) {
    case "tiktok":
      return `https://www.tiktok.com/@${encodeURIComponent(handle)}`;
    case "instagram":
      return `https://www.instagram.com/${encodeURIComponent(handle)}/`;
    case "x":
      return `https://x.com/${encodeURIComponent(handle)}`;
    case "linkedin": {
      if (handle.startsWith("in/")) {
        return `https://www.linkedin.com/in/${encodeURIComponent(handle.slice(3))}`;
      }
      const slug = handle.startsWith("company/") ? handle.slice(8) : handle;
      return `https://www.linkedin.com/company/${encodeURIComponent(slug)}`;
    }
    case "facebook":
      return `https://www.facebook.com/${encodeURIComponent(handle)}`;
  }
}

function buildActorInput(
  platform: ApifyTrendPlatform,
  handle: string,
  limit: number,
): Record<string, unknown> {
  const profileUrl = buildProfileUrl(platform, handle);
  switch (platform) {
    case "tiktok":
      return {
        profiles: [handle],
        resultsPerPage: limit,
      };
    case "instagram":
      return {
        directUrls: [profileUrl],
        resultsType: "posts",
        resultsLimit: limit,
      };
    case "x":
      return {
        twitterHandles: [handle],
        maxItems: limit,
      };
    case "linkedin":
      return {
        urls: [profileUrl],
        maxResults: limit,
      };
    case "facebook":
      return {
        startUrls: [{ url: profileUrl }],
        resultsLimit: limit,
      };
  }
}

function inferFormat(
  platform: ApifyTrendPlatform,
  item: z.infer<typeof apifyDatasetItemSchema>,
): TrendPostFormat {
  const kind = (item.mediaType ?? item.type ?? "").toLowerCase();
  if (
    kind.includes("carousel") ||
    kind.includes("sidecar") ||
    kind.includes("document") ||
    kind.includes("album")
  ) {
    return "carousel";
  }
  if (
    item.isVideo ||
    kind.includes("video") ||
    kind.includes("reel") ||
    kind.includes("clip") ||
    platform === "tiktok"
  ) {
    return "short_video";
  }
  if (kind.includes("thread")) {
    return "thread";
  }
  if (
    kind.includes("image") ||
    kind.includes("photo") ||
    platform === "instagram"
  ) {
    return "image";
  }
  return "text";
}

function buildFallbackPostUrl(
  platform: ApifyTrendPlatform,
  handle: string,
  externalPostId: string,
): string {
  switch (platform) {
    case "tiktok":
      return `https://www.tiktok.com/@${encodeURIComponent(handle)}/video/${encodeURIComponent(externalPostId)}`;
    case "instagram":
      return `https://www.instagram.com/p/${encodeURIComponent(externalPostId)}/`;
    case "x":
      return `https://x.com/${encodeURIComponent(handle)}/status/${encodeURIComponent(externalPostId)}`;
    case "linkedin":
    case "facebook":
      return buildProfileUrl(platform, handle);
  }
}

export interface ApifyTrendProviderOptions {
  apiToken?: string | (() => string | undefined);
  actorIds?: Partial<Record<ApifyTrendPlatform, string>>;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  timeoutMs?: number;
}

export class ApifyTrendProvider implements TrendDataProvider {
  readonly id = "apify" as const;
  readonly platforms = APIFY_PLATFORMS;

  private readonly resolveToken: () => string | undefined;
  private readonly actorIds: Record<ApifyTrendPlatform, string>;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(options: ApifyTrendProviderOptions = {}) {
    if (typeof options.apiToken === "function") {
      this.resolveToken = options.apiToken;
    } else if (typeof options.apiToken === "string") {
      const trimmed = options.apiToken.trim();
      this.resolveToken = () => (trimmed ? trimmed : undefined);
    } else {
      this.resolveToken = () => getEnv().APIFY_API_TOKEN;
    }
    this.actorIds = {
      ...DEFAULT_APIFY_ACTOR_IDS,
      ...options.actorIds,
    };
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.baseUrl = (options.baseUrl ?? APIFY_BASE_URL).replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? APIFY_TIMEOUT_MS;
  }

  isConfigured(): boolean {
    return Boolean(this.resolveToken());
  }

  async fetchAccountPosts(
    input: TrendFetchPostsInput,
  ): Promise<TrendFetchResult> {
    if (!isApifyPlatform(input.platform)) {
      throw new TrendProviderError({
        provider: this.id,
        platform: input.platform,
        code: "unsupported_platform",
        retryable: false,
        providerFailure: false,
        message: `ApifyTrendProvider does not support platform "${input.platform}"`,
      });
    }

    const token = this.resolveToken();
    if (!token) {
      throw new TrendProviderError({
        provider: this.id,
        platform: input.platform,
        code: "not_configured",
        retryable: false,
        providerFailure: false,
        message: "APIFY_API_TOKEN is not configured",
      });
    }

    const canonicalHandle = canonicalizeTrendHandle(
      input.platform,
      input.handle,
    );
    if (!canonicalHandle) {
      throw new TrendProviderError({
        provider: this.id,
        platform: input.platform,
        code: "not_found",
        status: 404,
        retryable: false,
        providerFailure: false,
        message: `Empty or invalid ${input.platform} handle`,
      });
    }

    const limit = clampLimit(input.limit, DEFAULT_LIMIT, MAX_LIMIT);
    const actorId = this.actorIds[input.platform];
    const url = new URL(
      `${this.baseUrl}/acts/${encodeURIComponent(actorId)}/run-sync-get-dataset-items`,
    );
    url.search = new URLSearchParams({
      timeout: String(APIFY_RUN_TIMEOUT_SEC),
      limit: String(limit),
    }).toString();

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(
          buildActorInput(input.platform, canonicalHandle, limit),
        ),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw normalizeFetchFailure({
        provider: this.id,
        platform: input.platform,
        error,
      });
    }

    if (!response.ok) {
      let detail: string | undefined;
      try {
        const errJson = await readBoundedJson(response, {
          maxBytes: MAX_PROVIDER_ERROR_BYTES,
          provider: this.id,
          platform: input.platform,
        });
        const parsedErr = apifyErrorEnvelopeSchema.safeParse(errJson);
        if (parsedErr.success) {
          detail = sanitizeErrorDetail(parsedErr.data.error?.message, [token]);
        }
      } catch {
        // Ignore unreadable or oversized error bodies.
      }
      throw classifyHttpStatusError({
        provider: this.id,
        platform: input.platform,
        status: response.status,
        detail,
      });
    }

    const rawJson = await readBoundedJson(response, {
      maxBytes: MAX_PROVIDER_RESPONSE_BYTES,
      provider: this.id,
      platform: input.platform,
    });

    const parsed = apifyDatasetResponseSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new TrendProviderError({
        provider: this.id,
        platform: input.platform,
        code: "invalid_response",
        status: response.status,
        retryable: false,
        providerFailure: true,
        message: `Apify ${input.platform} dataset response did not match expected array schema`,
        cause: parsed.error,
      });
    }

    const items = parsed.data;
    const first = items[0];
    const profileUrl = buildProfileUrl(input.platform, canonicalHandle);
    const allowedHosts = PLATFORM_URL_HOSTS[input.platform];

    const account: TrendAccountSnapshot = {
      canonicalHandle,
      externalAccountId:
        idToString(first?.authorMeta?.id) ?? idToString(first?.author?.id),
      displayName:
        nonEmptyString(first?.authorMeta?.nickName) ??
        nonEmptyString(first?.authorMeta?.name) ??
        nonEmptyString(first?.author?.name),
      profileUrl,
      followerCount:
        toNonNegativeInt(first?.authorMeta?.fans) ??
        toNonNegativeInt(first?.author?.followers),
    };

    const posts: NormalizedTrendPost[] = [];
    for (const item of items) {
      const externalPostId =
        idToString(item.id) ??
        idToString(item.postId) ??
        nonEmptyString(item.urn) ??
        nonEmptyString(item.shortCode);
      const publishedAt = parseFlexibleDate(
        item.createTimeISO ??
          item.publishedAt ??
          item.createdAt ??
          item.timestamp ??
          item.createTime ??
          item.time,
      );
      if (!externalPostId || !publishedAt) continue;

      const retweetCount = toNonNegativeInt32(item.retweetCount);
      const quoteCount = toNonNegativeInt32(item.quoteCount);
      const directShares = toNonNegativeInt32(
        item.shareCount ?? item.sharesCount ?? item.repostsCount ?? item.shares,
      );
      const shares =
        directShares ??
        (retweetCount !== null || quoteCount !== null
          ? Math.min(MAX_PG_INT32, (retweetCount ?? 0) + (quoteCount ?? 0))
          : null);

      const rawDuration = toNonNegativeInt(item.videoDuration ?? item.duration);
      const durationSec =
        rawDuration === null
          ? null
          : Math.min(
              MAX_PG_INT32,
              input.platform === "tiktok" && rawDuration > 10_000
                ? Math.round(rawDuration / 1_000)
                : rawDuration,
            );

      const postUrl =
        sanitizeHttpUrl(item.webVideoUrl, { allowedHosts }) ??
        sanitizeHttpUrl(item.permalink, { allowedHosts }) ??
        sanitizeHttpUrl(item.url, { allowedHosts }) ??
        buildFallbackPostUrl(input.platform, canonicalHandle, externalPostId);

      posts.push({
        externalPostId,
        postUrl,
        publishedAt,
        format: inferFormat(input.platform, item),
        caption: clipCaption(item.caption ?? item.fullText ?? item.text),
        thumbnailUrl:
          sanitizeHttpUrl(item.thumbnailUrl) ??
          sanitizeHttpUrl(item.displayUrl),
        durationSec,
        views: toNonNegativeInt(
          item.playCount ??
            item.videoPlayCount ??
            item.videoViewCount ??
            item.viewCount ??
            item.views,
        ),
        likes: toNonNegativeInt32(
          item.diggCount ?? item.likesCount ?? item.likeCount ?? item.likes,
        ),
        comments: toNonNegativeInt32(
          item.commentCount ??
            item.commentsCount ??
            item.replyCount ??
            item.comments,
        ),
        shares,
        saves: toNonNegativeInt32(
          item.collectCount ??
            item.bookmarkCount ??
            item.savesCount ??
            item.saves,
        ),
        adActiveDays: null,
        adEuReach: null,
      });
    }

    return {
      provider: this.id,
      platform: input.platform,
      account,
      posts: finalizeNormalizedPosts(posts, {
        since: input.since,
        limit,
      }),
      providerUnitsUsed: Math.max(1, items.length),
    };
  }
}
