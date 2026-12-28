import { z } from "zod";

import { getEnv } from "@/config/env";

import {
  canonicalizeTrendHandle,
  clampLimit,
  classifyHttpStatusError,
  clipCaption,
  finalizeNormalizedPosts,
  isYouTubeChannelId,
  MAX_PG_INT32,
  MAX_PROVIDER_ERROR_BYTES,
  MAX_PROVIDER_RESPONSE_BYTES,
  nonEmptyString,
  normalizeFetchFailure,
  PLATFORM_URL_HOSTS,
  parseFlexibleDate,
  parseIsoDurationSec,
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
  type TrendTranscriptInput,
  type TrendTranscriptPlatform,
  type TrendTranscriptResult,
} from "./types.js";

const SCRAPECREATORS_BASE_URL = "https://api.scrapecreators.com";
const SCRAPECREATORS_TIMEOUT_MS = 30_000;
const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;
const TRANSCRIPT_MAX_CHARS = 20_000;

const SUPPORTED_PLATFORMS = [
  "tiktok",
  "instagram",
  "x",
  "linkedin",
  "facebook",
  "youtube",
] as const;

type ScrapeCreatorsPlatform = (typeof SUPPORTED_PLATFORMS)[number];

const TRANSCRIPT_ENDPOINTS: Readonly<Record<TrendTranscriptPlatform, string>> =
  {
    tiktok: "/v1/tiktok/video/transcript",
    instagram: "/v2/instagram/media/transcript",
    youtube: "/v1/youtube/video/transcript",
  };

const numLikeSchema = z.union([z.number(), z.string()]).nullable().optional();
const dateLikeSchema = z.union([z.number(), z.string()]).nullable().optional();
const idLikeSchema = z.union([z.string(), z.number()]).nullable().optional();
const textOrObjSchema = z
  .union([
    z.string(),
    z.object({ text: z.string().nullable().optional() }).passthrough(),
  ])
  .nullable()
  .optional();

const envelopeErrorSchema = z
  .object({
    success: z.boolean().optional(),
    error: z.string().optional(),
    message: z.string().optional(),
    private: z.boolean().optional(),
    isPrivate: z.boolean().optional(),
  })
  .passthrough();

const tiktokVideoItemSchema = z
  .object({
    aweme_id: idLikeSchema,
    id: idLikeSchema,
    share_url: z.string().nullable().optional(),
    url: z.string().nullable().optional(),
    create_time: dateLikeSchema,
    created_at: dateLikeSchema,
    publishedAt: dateLikeSchema,
    desc: z.string().nullable().optional(),
    caption: z.string().nullable().optional(),
    image_post_info: z.unknown().optional(),
    author: z
      .object({
        uid: idLikeSchema,
        unique_id: z.string().nullable().optional(),
        nickname: z.string().nullable().optional(),
        follower_count: numLikeSchema,
      })
      .passthrough()
      .nullable()
      .optional(),
    video: z
      .object({
        duration: numLikeSchema,
        cover: z
          .object({
            url_list: z.array(z.string()).optional(),
          })
          .passthrough()
          .nullable()
          .optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
    statistics: z
      .object({
        play_count: numLikeSchema,
        digg_count: numLikeSchema,
        comment_count: numLikeSchema,
        share_count: numLikeSchema,
        collect_count: numLikeSchema,
      })
      .passthrough()
      .nullable()
      .optional(),
    play_count: numLikeSchema,
    views: numLikeSchema,
    digg_count: numLikeSchema,
    likes: numLikeSchema,
    comment_count: numLikeSchema,
    comments: numLikeSchema,
    share_count: numLikeSchema,
    shares: numLikeSchema,
    collect_count: numLikeSchema,
    saves: numLikeSchema,
    duration: numLikeSchema,
    thumbnailUrl: z.string().nullable().optional(),
  })
  .passthrough();

const tiktokResponseSchema = z
  .object({
    aweme_list: z.array(tiktokVideoItemSchema).optional(),
    videos: z.array(tiktokVideoItemSchema).optional(),
    data: z.array(tiktokVideoItemSchema).optional(),
    has_more: z.union([z.boolean(), z.number()]).optional(),
    max_cursor: idLikeSchema,
    user: z
      .object({
        id: idLikeSchema,
        uniqueId: z.string().nullable().optional(),
        nickname: z.string().nullable().optional(),
        followerCount: numLikeSchema,
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough()
  .refine(
    (d) =>
      Array.isArray(d.aweme_list) ||
      Array.isArray(d.videos) ||
      Array.isArray(d.data) ||
      d.user != null,
    { message: "Expected TikTok collection or user field" },
  );

const instagramItemSchema = z
  .object({
    id: idLikeSchema,
    pk: idLikeSchema,
    code: z.string().nullable().optional(),
    shortcode: z.string().nullable().optional(),
    url: z.string().nullable().optional(),
    permalink: z.string().nullable().optional(),
    taken_at: dateLikeSchema,
    taken_at_timestamp: dateLikeSchema,
    timestamp: dateLikeSchema,
    publishedAt: dateLikeSchema,
    media_type: z.union([z.number(), z.string()]).nullable().optional(),
    product_type: z.string().nullable().optional(),
    is_video: z.boolean().nullable().optional(),
    caption: textOrObjSchema,
    display_url: z.string().nullable().optional(),
    thumbnail_url: z.string().nullable().optional(),
    thumbnailUrl: z.string().nullable().optional(),
    video_duration: numLikeSchema,
    duration: numLikeSchema,
    play_count: numLikeSchema,
    view_count: numLikeSchema,
    video_view_count: numLikeSchema,
    views: numLikeSchema,
    like_count: numLikeSchema,
    likes: numLikeSchema,
    comment_count: numLikeSchema,
    comments: numLikeSchema,
    share_count: numLikeSchema,
    shares: numLikeSchema,
    save_count: numLikeSchema,
    saves: numLikeSchema,
    user: z
      .object({
        pk: idLikeSchema,
        id: idLikeSchema,
        username: z.string().nullable().optional(),
        full_name: z.string().nullable().optional(),
        follower_count: numLikeSchema,
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();

const instagramResponseSchema = z
  .object({
    items: z.array(instagramItemSchema).optional(),
    posts: z.array(instagramItemSchema).optional(),
    data: z.array(instagramItemSchema).optional(),
    more_available: z.boolean().optional(),
    next_max_id: z.string().nullable().optional(),
    user: z
      .object({
        id: idLikeSchema,
        pk: idLikeSchema,
        username: z.string().nullable().optional(),
        full_name: z.string().nullable().optional(),
        follower_count: numLikeSchema,
        followers: numLikeSchema,
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough()
  .refine(
    (d) =>
      Array.isArray(d.items) ||
      Array.isArray(d.posts) ||
      Array.isArray(d.data) ||
      d.user != null,
    { message: "Expected Instagram collection or user field" },
  );

const xTweetItemSchema = z
  .object({
    rest_id: idLikeSchema,
    id_str: z.string().nullable().optional(),
    id: idLikeSchema,
    url: z.string().nullable().optional(),
    created_at: dateLikeSchema,
    publishedAt: dateLikeSchema,
    full_text: z.string().nullable().optional(),
    text: z.string().nullable().optional(),
    views: z
      .union([numLikeSchema, z.object({ count: numLikeSchema }).passthrough()])
      .nullable()
      .optional(),
    view_count: numLikeSchema,
    favorite_count: numLikeSchema,
    likes: numLikeSchema,
    reply_count: numLikeSchema,
    replies: numLikeSchema,
    retweet_count: numLikeSchema,
    retweets: numLikeSchema,
    quote_count: numLikeSchema,
    bookmark_count: numLikeSchema,
    bookmarks: numLikeSchema,
    is_thread: z.boolean().nullable().optional(),
    legacy: z
      .object({
        id_str: z.string().nullable().optional(),
        created_at: dateLikeSchema,
        full_text: z.string().nullable().optional(),
        favorite_count: numLikeSchema,
        reply_count: numLikeSchema,
        retweet_count: numLikeSchema,
        quote_count: numLikeSchema,
        bookmark_count: numLikeSchema,
        extended_entities: z
          .object({
            media: z
              .array(
                z
                  .object({
                    type: z.string().optional(),
                    media_url_https: z.string().optional(),
                    video_info: z
                      .object({ duration_millis: numLikeSchema })
                      .passthrough()
                      .optional(),
                  })
                  .passthrough(),
              )
              .optional(),
          })
          .passthrough()
          .optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
    media: z
      .array(
        z
          .object({
            type: z.string().optional(),
            url: z.string().optional(),
            thumbnailUrl: z.string().optional(),
          })
          .passthrough(),
      )
      .nullable()
      .optional(),
    author: z
      .object({
        id: idLikeSchema,
        rest_id: idLikeSchema,
        screen_name: z.string().nullable().optional(),
        name: z.string().nullable().optional(),
        followers_count: numLikeSchema,
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();

const xResponseSchema = z
  .object({
    tweets: z.array(xTweetItemSchema).optional(),
    data: z.array(xTweetItemSchema).optional(),
    user: z
      .object({
        id: idLikeSchema,
        rest_id: idLikeSchema,
        screen_name: z.string().nullable().optional(),
        name: z.string().nullable().optional(),
        followers_count: numLikeSchema,
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough()
  .refine(
    (d) => Array.isArray(d.tweets) || Array.isArray(d.data) || d.user != null,
    { message: "Expected X tweets collection or user field" },
  );

const linkedinPostItemSchema = z
  .object({
    urn: z.string().nullable().optional(),
    id: idLikeSchema,
    url: z.string().nullable().optional(),
    link: z.string().nullable().optional(),
    permalink: z.string().nullable().optional(),
    publishedAt: dateLikeSchema,
    datePublished: dateLikeSchema,
    postedAt: dateLikeSchema,
    createdAt: dateLikeSchema,
    date: dateLikeSchema,
    text: z.string().nullable().optional(),
    title: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    commentary: z.string().nullable().optional(),
    caption: z.string().nullable().optional(),
    type: z.string().nullable().optional(),
    mediaType: z.string().nullable().optional(),
    activityType: z.string().nullable().optional(),
    thumbnailUrl: z.string().nullable().optional(),
    imageUrl: z.string().nullable().optional(),
    duration: numLikeSchema,
    views: numLikeSchema,
    impressions: numLikeSchema,
    likes: numLikeSchema,
    likeCount: numLikeSchema,
    numLikes: numLikeSchema,
    reactionCount: numLikeSchema,
    comments: numLikeSchema,
    commentCount: numLikeSchema,
    numComments: numLikeSchema,
    shares: numLikeSchema,
    reposts: numLikeSchema,
    numReposts: numLikeSchema,
  })
  .passthrough();

const linkedinPostDetailSchema = z
  .object({
    likeCount: numLikeSchema,
    likes: numLikeSchema,
    reactionCount: numLikeSchema,
    commentCount: numLikeSchema,
    comments: z.union([numLikeSchema, z.array(z.unknown())]).optional(),
    description: z.string().nullable().optional(),
    image: z.string().nullable().optional(),
    media: z.string().nullable().optional(),
    images: z.array(z.string()).nullable().optional(),
  })
  .passthrough();

const linkedinResponseSchema = z
  .object({
    posts: z.array(linkedinPostItemSchema).optional(),
    recentPosts: z.array(linkedinPostItemSchema).optional(),
    data: z.array(linkedinPostItemSchema).optional(),
    id: idLikeSchema,
    name: z.string().nullable().optional(),
    url: z.string().nullable().optional(),
    followers: numLikeSchema,
    company: z
      .object({
        id: idLikeSchema,
        name: z.string().nullable().optional(),
        url: z.string().nullable().optional(),
        followerCount: numLikeSchema,
        followers: numLikeSchema,
      })
      .passthrough()
      .nullable()
      .optional(),
    profile: z
      .object({
        id: idLikeSchema,
        name: z.string().nullable().optional(),
        url: z.string().nullable().optional(),
        followerCount: numLikeSchema,
        followers: numLikeSchema,
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough()
  .refine(
    (d) =>
      Array.isArray(d.posts) ||
      Array.isArray(d.recentPosts) ||
      Array.isArray(d.data) ||
      d.company != null ||
      d.profile != null ||
      d.name != null,
    { message: "Expected LinkedIn posts collection or profile field" },
  );

const facebookPostItemSchema = z
  .object({
    id: idLikeSchema,
    post_id: idLikeSchema,
    url: z.string().nullable().optional(),
    permalink: z.string().nullable().optional(),
    publish_time: dateLikeSchema,
    created_time: dateLikeSchema,
    publishedAt: dateLikeSchema,
    text: z.string().nullable().optional(),
    message: z.string().nullable().optional(),
    caption: z.string().nullable().optional(),
    type: z.string().nullable().optional(),
    is_video: z.boolean().nullable().optional(),
    thumbnail_url: z.string().nullable().optional(),
    thumbnailUrl: z.string().nullable().optional(),
    duration: numLikeSchema,
    views: numLikeSchema,
    video_view_count: numLikeSchema,
    likes: numLikeSchema,
    reaction_count: numLikeSchema,
    comments: numLikeSchema,
    comment_count: numLikeSchema,
    shares: numLikeSchema,
    share_count: numLikeSchema,
  })
  .passthrough();

const facebookResponseSchema = z
  .object({
    posts: z.array(facebookPostItemSchema).optional(),
    data: z.array(facebookPostItemSchema).optional(),
    page: z
      .object({
        id: idLikeSchema,
        name: z.string().nullable().optional(),
        url: z.string().nullable().optional(),
        followers: numLikeSchema,
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough()
  .refine(
    (d) => Array.isArray(d.posts) || Array.isArray(d.data) || d.page != null,
    { message: "Expected Facebook posts collection or page field" },
  );

const youtubeFallbackItemSchema = z
  .object({
    id: idLikeSchema,
    videoId: z.string().nullable().optional(),
    url: z.string().nullable().optional(),
    publishedAt: dateLikeSchema,
    publishedTime: dateLikeSchema,
    publishDate: dateLikeSchema,
    title: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    thumbnail: z.string().nullable().optional(),
    thumbnailUrl: z.string().nullable().optional(),
    lengthSeconds: numLikeSchema,
    durationSec: numLikeSchema,
    duration: z.union([z.number(), z.string()]).nullable().optional(),
    viewCountInt: numLikeSchema,
    viewCount: numLikeSchema,
    views: numLikeSchema,
    likeCount: numLikeSchema,
    likes: numLikeSchema,
    commentCount: numLikeSchema,
    comments: numLikeSchema,
    channel: z
      .object({
        id: idLikeSchema,
        title: z.string().nullable().optional(),
        name: z.string().nullable().optional(),
        handle: z.string().nullable().optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();

const youtubeFallbackResponseSchema = z
  .object({
    videos: z.array(youtubeFallbackItemSchema).optional(),
    data: z.array(youtubeFallbackItemSchema).optional(),
    channel: z
      .object({
        id: idLikeSchema,
        name: z.string().nullable().optional(),
        handle: z.string().nullable().optional(),
        url: z.string().nullable().optional(),
        subscriberCount: numLikeSchema,
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough()
  .refine(
    (d) =>
      Array.isArray(d.videos) || Array.isArray(d.data) || d.channel != null,
    { message: "Expected YouTube videos collection or channel field" },
  );

const transcriptResponseSchema = z
  .object({
    transcript: z
      .union([
        z.string(),
        z.array(z.object({ text: z.string().optional() }).passthrough()),
      ])
      .nullable()
      .optional(),
    transcript_only_text: z.string().nullable().optional(),
    transcripts: z
      .array(z.object({ text: z.string().optional() }).passthrough())
      .nullable()
      .optional(),
    text: z.string().nullable().optional(),
  })
  .passthrough()
  .refine(
    (d) =>
      d.transcript !== undefined ||
      d.transcript_only_text !== undefined ||
      d.transcripts !== undefined ||
      d.text !== undefined,
    { message: "Expected transcript field" },
  );

function idToString(value: string | number | null | undefined): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return nonEmptyString(value);
}

function extractText(
  value: string | { text?: string | null } | null | undefined,
): string | null {
  if (typeof value === "string") return nonEmptyString(value);
  if (value && typeof value === "object") return nonEmptyString(value.text);
  return null;
}

function normalizeTikTokDurationSec(value: unknown): number | null {
  const num = toNonNegativeInt(value);
  if (num === null) return null;
  // TikTok raw responses sometimes report duration in milliseconds (> 10,000).
  const seconds = num > 10_000 ? Math.round(num / 1_000) : num;
  return Math.min(seconds, MAX_PG_INT32);
}

function isSupportedPlatform(
  platform: TrendPlatform,
): platform is ScrapeCreatorsPlatform {
  return (SUPPORTED_PLATFORMS as readonly string[]).includes(platform);
}

function isExplicitPrivateMessage(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    lower.includes("private account") ||
    lower.includes("account is private") ||
    lower.includes("private profile") ||
    lower.includes("profile is private") ||
    lower.includes("is_private")
  );
}

export interface ScrapeCreatorsTrendProviderOptions {
  apiKey?: string | (() => string | undefined);
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  timeoutMs?: number;
}

export class ScrapeCreatorsTrendProvider implements TrendDataProvider {
  readonly id = "scrapecreators" as const;
  readonly platforms = SUPPORTED_PLATFORMS;

  private readonly resolveApiKey: () => string | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(options: ScrapeCreatorsTrendProviderOptions = {}) {
    if (typeof options.apiKey === "function") {
      this.resolveApiKey = options.apiKey;
    } else if (typeof options.apiKey === "string") {
      const trimmed = options.apiKey.trim();
      this.resolveApiKey = () => (trimmed ? trimmed : undefined);
    } else {
      this.resolveApiKey = () => getEnv().SCRAPECREATORS_API_KEY;
    }
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.baseUrl = (options.baseUrl ?? SCRAPECREATORS_BASE_URL).replace(
      /\/+$/,
      "",
    );
    this.timeoutMs = options.timeoutMs ?? SCRAPECREATORS_TIMEOUT_MS;
  }

  isConfigured(): boolean {
    return Boolean(this.resolveApiKey());
  }

  private async requestJson<T>(
    platform: TrendPlatform,
    path: string,
    params: Record<string, string>,
    apiKey: string,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const url = new URL(`${this.baseUrl}${path}`);
    url.search = new URLSearchParams(params).toString();

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        headers: {
          accept: "application/json",
          "x-api-key": apiKey,
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw normalizeFetchFailure({
        provider: this.id,
        platform,
        error,
      });
    }

    if (!response.ok) {
      let detail: string | undefined;
      let isPrivateAccount = false;
      const canClassifyPrivateAccount =
        response.status !== 401 &&
        response.status !== 429 &&
        response.status < 500;
      try {
        const errJson = await readBoundedJson(response, {
          maxBytes: MAX_PROVIDER_ERROR_BYTES,
          provider: this.id,
          platform,
        });
        const parsedErr = envelopeErrorSchema.safeParse(errJson);
        if (parsedErr.success) {
          const rawDetail = parsedErr.data.message ?? parsedErr.data.error;
          detail = sanitizeErrorDetail(rawDetail, [apiKey]);
          if (
            canClassifyPrivateAccount &&
            (parsedErr.data.private ||
              parsedErr.data.isPrivate ||
              (rawDetail !== undefined && isExplicitPrivateMessage(rawDetail)))
          ) {
            isPrivateAccount = true;
          }
        }
      } catch {
        // Ignore unreadable, non-JSON, empty, HTML, or oversized error bodies;
        // fall through to HTTP status classification.
      }

      if (isPrivateAccount) {
        throw new TrendProviderError({
          provider: this.id,
          platform,
          code: "private_account",
          status: response.status,
          retryable: false,
          providerFailure: false,
          message: `ScrapeCreators reported private account (${response.status})`,
        });
      }

      throw classifyHttpStatusError({
        provider: this.id,
        platform,
        status: response.status,
        detail,
      });
    }

    const rawJson = await readBoundedJson(response, {
      maxBytes: MAX_PROVIDER_RESPONSE_BYTES,
      provider: this.id,
      platform,
    });

    const envelope = envelopeErrorSchema.safeParse(rawJson);
    if (envelope.success) {
      if (envelope.data.private || envelope.data.isPrivate) {
        throw new TrendProviderError({
          provider: this.id,
          platform,
          code: "private_account",
          status: response.status,
          retryable: false,
          providerFailure: false,
          message: "ScrapeCreators reported private account",
        });
      }
      if (envelope.data.success === false) {
        const rawMsg = envelope.data.message ?? envelope.data.error ?? "";
        const msgLower = rawMsg.toLowerCase();
        const safeMsg = sanitizeErrorDetail(rawMsg, [apiKey]);
        if (
          msgLower.includes("rate limit") ||
          msgLower.includes("rate_limit") ||
          msgLower.includes("too many requests") ||
          msgLower.includes("quota")
        ) {
          throw new TrendProviderError({
            provider: this.id,
            platform,
            code: "rate_limited",
            status: 429,
            retryable: true,
            providerFailure: true,
            message: safeMsg
              ? `ScrapeCreators rate limited request: ${safeMsg}`
              : "ScrapeCreators rate limited request",
          });
        }
        if (
          msgLower.includes("unauthorized") ||
          msgLower.includes("invalid api key") ||
          msgLower.includes("invalid key")
        ) {
          throw new TrendProviderError({
            provider: this.id,
            platform,
            code: "auth_failed",
            status: 401,
            retryable: false,
            providerFailure: true,
            message: safeMsg
              ? `ScrapeCreators rejected credentials: ${safeMsg}`
              : "ScrapeCreators rejected credentials",
          });
        }
        if (
          msgLower.includes("not found") ||
          msgLower.includes("does not exist")
        ) {
          throw new TrendProviderError({
            provider: this.id,
            platform,
            code: "not_found",
            status: 404,
            retryable: false,
            providerFailure: false,
            message: "ScrapeCreators reported account not found",
          });
        }
        if (isExplicitPrivateMessage(rawMsg)) {
          throw new TrendProviderError({
            provider: this.id,
            platform,
            code: "private_account",
            status: 403,
            retryable: false,
            providerFailure: false,
            message: "ScrapeCreators reported private account",
          });
        }
        throw new TrendProviderError({
          provider: this.id,
          platform,
          code: "upstream_error",
          status: response.status,
          retryable: true,
          providerFailure: true,
          message: `ScrapeCreators returned failure envelope: ${safeMsg ?? "unknown error"}`,
        });
      }
    }

    const parsed = schema.safeParse(rawJson);
    if (!parsed.success) {
      throw new TrendProviderError({
        provider: this.id,
        platform,
        code: "invalid_response",
        status: response.status,
        retryable: false,
        providerFailure: true,
        message: `ScrapeCreators ${platform} response did not match expected schema`,
        cause: parsed.error,
      });
    }

    return parsed.data;
  }

  async fetchAccountPosts(
    input: TrendFetchPostsInput,
  ): Promise<TrendFetchResult> {
    if (!isSupportedPlatform(input.platform)) {
      throw new TrendProviderError({
        provider: this.id,
        platform: input.platform,
        code: "unsupported_platform",
        retryable: false,
        providerFailure: false,
        message: `ScrapeCreatorsTrendProvider does not support platform "${input.platform}"`,
      });
    }

    const apiKey = this.resolveApiKey();
    if (!apiKey) {
      throw new TrendProviderError({
        provider: this.id,
        platform: input.platform,
        code: "not_configured",
        retryable: false,
        providerFailure: false,
        message: "SCRAPECREATORS_API_KEY is not configured",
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

    const platform: ScrapeCreatorsPlatform = input.platform;
    switch (platform) {
      case "tiktok":
        return this.fetchTikTok(canonicalHandle, limit, input.since, apiKey);
      case "instagram":
        return this.fetchInstagram(canonicalHandle, limit, input.since, apiKey);
      case "x":
        return this.fetchX(canonicalHandle, limit, input.since, apiKey);
      case "linkedin":
        return this.fetchLinkedIn(canonicalHandle, limit, input.since, apiKey);
      case "facebook":
        return this.fetchFacebook(canonicalHandle, limit, input.since, apiKey);
      case "youtube":
        return this.fetchYouTube(
          canonicalHandle,
          input.externalAccountId,
          limit,
          input.since,
          apiKey,
        );
    }
  }

  private async fetchTikTok(
    handle: string,
    limit: number,
    since: Date | undefined,
    apiKey: string,
  ): Promise<TrendFetchResult> {
    const data = await this.requestJson(
      "tiktok",
      "/v3/tiktok/profile/videos",
      { handle },
      apiKey,
      tiktokResponseSchema,
    );
    let providerUnitsUsed = 1;
    const items = [...(data.aweme_list ?? data.videos ?? data.data ?? [])];
    const nextCursor = idToString(data.max_cursor);
    if (
      items.length < limit &&
      Boolean(data.has_more) &&
      nextCursor &&
      nextCursor !== "0"
    ) {
      try {
        const page2 = await this.requestJson(
          "tiktok",
          "/v3/tiktok/profile/videos",
          { handle, max_cursor: nextCursor },
          apiKey,
          tiktokResponseSchema,
        );
        providerUnitsUsed += 1;
        items.push(...(page2.aweme_list ?? page2.videos ?? page2.data ?? []));
      } catch {
        // Fail-open on optional page-2 fetch.
      }
    }
    const firstAuthor = items[0]?.author;
    const allowedHosts = PLATFORM_URL_HOSTS.tiktok;

    const account: TrendAccountSnapshot = {
      canonicalHandle: handle,
      externalAccountId:
        idToString(data.user?.id) ?? idToString(firstAuthor?.uid),
      displayName:
        nonEmptyString(data.user?.nickname) ??
        nonEmptyString(firstAuthor?.nickname),
      profileUrl: `https://www.tiktok.com/@${encodeURIComponent(handle)}`,
      followerCount:
        toNonNegativeInt(data.user?.followerCount) ??
        toNonNegativeInt(firstAuthor?.follower_count),
    };

    const posts: NormalizedTrendPost[] = [];
    for (const item of items) {
      const externalPostId = idToString(item.aweme_id) ?? idToString(item.id);
      const publishedAt = parseFlexibleDate(
        item.create_time ?? item.created_at ?? item.publishedAt,
      );
      if (!externalPostId || !publishedAt) continue;

      const format: TrendPostFormat = item.image_post_info
        ? "carousel"
        : "short_video";
      const stats = item.statistics;
      posts.push({
        externalPostId,
        postUrl:
          sanitizeHttpUrl(item.share_url, { allowedHosts }) ??
          sanitizeHttpUrl(item.url, { allowedHosts }) ??
          `https://www.tiktok.com/@${encodeURIComponent(handle)}/video/${encodeURIComponent(externalPostId)}`,
        publishedAt,
        format,
        caption: clipCaption(item.desc ?? item.caption),
        thumbnailUrl:
          sanitizeHttpUrl(item.video?.cover?.url_list?.[0]) ??
          sanitizeHttpUrl(item.thumbnailUrl),
        durationSec: normalizeTikTokDurationSec(
          item.video?.duration ?? item.duration,
        ),
        views: toNonNegativeInt(
          stats?.play_count ?? item.play_count ?? item.views,
        ),
        likes: toNonNegativeInt32(
          stats?.digg_count ?? item.digg_count ?? item.likes,
        ),
        comments: toNonNegativeInt32(
          stats?.comment_count ?? item.comment_count ?? item.comments,
        ),
        shares: toNonNegativeInt32(
          stats?.share_count ?? item.share_count ?? item.shares,
        ),
        saves: toNonNegativeInt32(
          stats?.collect_count ?? item.collect_count ?? item.saves,
        ),
        adActiveDays: null,
        adEuReach: null,
      });
    }

    return {
      provider: this.id,
      platform: "tiktok",
      account,
      posts: finalizeNormalizedPosts(posts, { since, limit }),
      providerUnitsUsed,
    };
  }

  private async fetchInstagram(
    handle: string,
    limit: number,
    since: Date | undefined,
    apiKey: string,
  ): Promise<TrendFetchResult> {
    const data = await this.requestJson(
      "instagram",
      "/v2/instagram/user/posts",
      { handle },
      apiKey,
      instagramResponseSchema,
    );
    let providerUnitsUsed = 1;
    const items = [...(data.items ?? data.posts ?? data.data ?? [])];
    const nextMaxId = nonEmptyString(data.next_max_id);
    if (items.length < limit && data.more_available && nextMaxId) {
      try {
        const page2 = await this.requestJson(
          "instagram",
          "/v2/instagram/user/posts",
          { handle, next_max_id: nextMaxId },
          apiKey,
          instagramResponseSchema,
        );
        providerUnitsUsed += 1;
        items.push(...(page2.items ?? page2.posts ?? page2.data ?? []));
      } catch {
        // Fail-open on optional page-2 fetch.
      }
    }
    const firstUser = items[0]?.user;
    const allowedHosts = PLATFORM_URL_HOSTS.instagram;

    const account: TrendAccountSnapshot = {
      canonicalHandle: handle,
      externalAccountId:
        idToString(data.user?.id) ??
        idToString(data.user?.pk) ??
        idToString(firstUser?.id) ??
        idToString(firstUser?.pk),
      displayName:
        nonEmptyString(data.user?.full_name) ??
        nonEmptyString(firstUser?.full_name),
      profileUrl: `https://www.instagram.com/${encodeURIComponent(handle)}/`,
      followerCount:
        toNonNegativeInt(data.user?.follower_count ?? data.user?.followers) ??
        toNonNegativeInt(firstUser?.follower_count),
    };

    const posts: NormalizedTrendPost[] = [];
    for (const item of items) {
      const code = nonEmptyString(item.code ?? item.shortcode);
      const externalPostId = idToString(item.id) ?? idToString(item.pk) ?? code;
      const publishedAt = parseFlexibleDate(
        item.taken_at ??
          item.taken_at_timestamp ??
          item.timestamp ??
          item.publishedAt,
      );
      if (!externalPostId || !publishedAt) continue;

      const mediaTypeStr =
        typeof item.media_type === "string"
          ? item.media_type.toLowerCase()
          : "";
      const productTypeStr = (item.product_type ?? "").toLowerCase();
      let format: TrendPostFormat = "image";
      if (
        item.media_type === 8 ||
        mediaTypeStr.includes("carousel") ||
        productTypeStr.includes("carousel")
      ) {
        format = "carousel";
      } else if (
        item.is_video ||
        item.media_type === 2 ||
        mediaTypeStr.includes("video") ||
        mediaTypeStr.includes("reel") ||
        productTypeStr === "clips"
      ) {
        format = "short_video";
      }

      const fallbackUrl = code
        ? format === "short_video"
          ? `https://www.instagram.com/reel/${encodeURIComponent(code)}/`
          : `https://www.instagram.com/p/${encodeURIComponent(code)}/`
        : `https://www.instagram.com/${encodeURIComponent(handle)}/`;

      posts.push({
        externalPostId,
        postUrl:
          sanitizeHttpUrl(item.permalink, { allowedHosts }) ??
          sanitizeHttpUrl(item.url, { allowedHosts }) ??
          fallbackUrl,
        publishedAt,
        format,
        caption: clipCaption(extractText(item.caption)),
        thumbnailUrl:
          sanitizeHttpUrl(item.thumbnail_url) ??
          sanitizeHttpUrl(item.thumbnailUrl) ??
          sanitizeHttpUrl(item.display_url),
        durationSec: toNonNegativeInt32(item.video_duration ?? item.duration),
        views: toNonNegativeInt(
          item.play_count ??
            item.view_count ??
            item.video_view_count ??
            item.views,
        ),
        likes: toNonNegativeInt32(item.like_count ?? item.likes),
        comments: toNonNegativeInt32(item.comment_count ?? item.comments),
        shares: toNonNegativeInt32(item.share_count ?? item.shares),
        saves: toNonNegativeInt32(item.save_count ?? item.saves),
        adActiveDays: null,
        adEuReach: null,
      });
    }

    return {
      provider: this.id,
      platform: "instagram",
      account,
      posts: finalizeNormalizedPosts(posts, { since, limit }),
      providerUnitsUsed,
    };
  }

  private async fetchX(
    handle: string,
    limit: number,
    since: Date | undefined,
    apiKey: string,
  ): Promise<TrendFetchResult> {
    const data = await this.requestJson(
      "x",
      "/v1/twitter/user-tweets",
      { handle },
      apiKey,
      xResponseSchema,
    );
    const items = data.tweets ?? data.data ?? [];
    const firstAuthor = items[0]?.author;
    const allowedHosts = PLATFORM_URL_HOSTS.x;

    const account: TrendAccountSnapshot = {
      canonicalHandle: handle,
      externalAccountId:
        idToString(data.user?.rest_id) ??
        idToString(data.user?.id) ??
        idToString(firstAuthor?.rest_id) ??
        idToString(firstAuthor?.id),
      displayName:
        nonEmptyString(data.user?.name) ?? nonEmptyString(firstAuthor?.name),
      profileUrl: `https://x.com/${encodeURIComponent(handle)}`,
      followerCount:
        toNonNegativeInt(data.user?.followers_count) ??
        toNonNegativeInt(firstAuthor?.followers_count),
    };

    const posts: NormalizedTrendPost[] = [];
    for (const item of items) {
      const legacy = item.legacy;
      const externalPostId =
        idToString(item.rest_id) ??
        nonEmptyString(item.id_str) ??
        idToString(item.id) ??
        nonEmptyString(legacy?.id_str);
      const publishedAt = parseFlexibleDate(
        item.created_at ?? legacy?.created_at ?? item.publishedAt,
      );
      if (!externalPostId || !publishedAt) continue;

      const legacyMedia = legacy?.extended_entities?.media ?? [];
      const topMedia = item.media ?? [];
      const hasVideo =
        legacyMedia.some(
          (m) => m.type === "video" || m.type === "animated_gif",
        ) ||
        topMedia.some((m) => m.type === "video" || m.type === "animated_gif");
      const hasImage =
        legacyMedia.some((m) => m.type === "photo") ||
        topMedia.some((m) => m.type === "photo" || m.type === "image");

      let format: TrendPostFormat = "text";
      if (hasVideo) format = "short_video";
      else if (hasImage) format = "image";
      else if (item.is_thread) format = "thread";

      const viewsRaw =
        item.views && typeof item.views === "object"
          ? item.views.count
          : (item.views ?? item.view_count);

      const retweets = toNonNegativeInt32(
        item.retweet_count ?? legacy?.retweet_count ?? item.retweets,
      );
      const quotes = toNonNegativeInt32(
        item.quote_count ?? legacy?.quote_count,
      );
      const shares =
        retweets !== null || quotes !== null
          ? Math.min(MAX_PG_INT32, (retweets ?? 0) + (quotes ?? 0))
          : null;

      const durationMillis = legacyMedia.find(
        (m) => m.video_info?.duration_millis !== undefined,
      )?.video_info?.duration_millis;
      const durationMsInt = toNonNegativeInt(durationMillis);

      posts.push({
        externalPostId,
        postUrl:
          sanitizeHttpUrl(item.url, { allowedHosts }) ??
          `https://x.com/${encodeURIComponent(handle)}/status/${encodeURIComponent(externalPostId)}`,
        publishedAt,
        format,
        caption: clipCaption(item.full_text ?? legacy?.full_text ?? item.text),
        thumbnailUrl:
          sanitizeHttpUrl(legacyMedia[0]?.media_url_https) ??
          sanitizeHttpUrl(topMedia[0]?.thumbnailUrl) ??
          sanitizeHttpUrl(topMedia[0]?.url),
        durationSec:
          durationMsInt !== null
            ? Math.min(MAX_PG_INT32, Math.round(durationMsInt / 1_000))
            : null,
        views: toNonNegativeInt(viewsRaw),
        likes: toNonNegativeInt32(
          item.favorite_count ?? legacy?.favorite_count ?? item.likes,
        ),
        comments: toNonNegativeInt32(
          item.reply_count ?? legacy?.reply_count ?? item.replies,
        ),
        shares,
        saves: toNonNegativeInt32(
          item.bookmark_count ?? legacy?.bookmark_count ?? item.bookmarks,
        ),
        adActiveDays: null,
        adEuReach: null,
      });
    }

    return {
      provider: this.id,
      platform: "x",
      account,
      posts: finalizeNormalizedPosts(posts, { since, limit }),
      providerUnitsUsed: 1,
    };
  }

  private async fetchLinkedIn(
    handle: string,
    limit: number,
    since: Date | undefined,
    apiKey: string,
  ): Promise<TrendFetchResult> {
    const isPersonalProfile = handle.startsWith("in/");
    const slug = handle.startsWith("company/")
      ? handle.slice("company/".length)
      : isPersonalProfile
        ? handle.slice("in/".length)
        : handle;
    const profileUrl = isPersonalProfile
      ? `https://www.linkedin.com/in/${encodeURIComponent(slug)}`
      : `https://www.linkedin.com/company/${encodeURIComponent(slug)}`;
    const endpoint = isPersonalProfile
      ? "/v1/linkedin/profile"
      : "/v1/linkedin/company/posts";

    const data = await this.requestJson(
      "linkedin",
      endpoint,
      { url: profileUrl },
      apiKey,
      linkedinResponseSchema,
    );
    let providerUnitsUsed = 1;
    const items = [...(data.posts ?? data.recentPosts ?? data.data ?? [])];
    if (!isPersonalProfile && items.length >= 6 && items.length < limit) {
      try {
        const page2 = await this.requestJson(
          "linkedin",
          endpoint,
          { url: profileUrl, page: "2" },
          apiKey,
          linkedinResponseSchema,
        );
        providerUnitsUsed += 1;
        items.push(...(page2.posts ?? page2.data ?? []));
      } catch {
        // Fail-open on optional page-2 fetch.
      }
    }
    const owner = data.company ?? data.profile;
    const allowedHosts = PLATFORM_URL_HOSTS.linkedin;

    const account: TrendAccountSnapshot = {
      canonicalHandle: handle,
      externalAccountId: idToString(owner?.id ?? data.id),
      displayName: nonEmptyString(owner?.name ?? data.name),
      profileUrl:
        sanitizeHttpUrl(owner?.url ?? data.url, { allowedHosts }) ?? profileUrl,
      followerCount: toNonNegativeInt(
        owner?.followerCount ?? owner?.followers ?? data.followers,
      ),
    };

    const posts: NormalizedTrendPost[] = [];
    for (const item of items) {
      const externalPostId = nonEmptyString(item.urn) ?? idToString(item.id);
      const publishedAt = parseFlexibleDate(
        item.publishedAt ??
          item.datePublished ??
          item.postedAt ??
          item.createdAt ??
          item.date,
      );
      if (!externalPostId || !publishedAt) continue;

      const kind = (
        item.mediaType ??
        item.type ??
        item.activityType ??
        ""
      ).toLowerCase();
      let format: TrendPostFormat = "text";
      if (
        kind.includes("carousel") ||
        kind.includes("document") ||
        kind.includes("slide") ||
        kind.includes("pdf")
      ) {
        format = "carousel";
      } else if (kind.includes("video")) {
        format = "short_video";
      } else if (kind.includes("image") || kind.includes("photo")) {
        format = "image";
      }

      posts.push({
        externalPostId,
        postUrl:
          sanitizeHttpUrl(item.url, { allowedHosts }) ??
          sanitizeHttpUrl(item.link, { allowedHosts }) ??
          sanitizeHttpUrl(item.permalink, { allowedHosts }) ??
          profileUrl,
        publishedAt,
        format,
        caption: clipCaption(
          item.text ??
            item.title ??
            item.description ??
            item.commentary ??
            item.caption,
        ),
        thumbnailUrl:
          sanitizeHttpUrl(item.thumbnailUrl) ?? sanitizeHttpUrl(item.imageUrl),
        durationSec: toNonNegativeInt32(item.duration),
        views: toNonNegativeInt(item.views ?? item.impressions),
        likes: toNonNegativeInt32(
          item.likes ?? item.likeCount ?? item.numLikes ?? item.reactionCount,
        ),
        comments: toNonNegativeInt32(
          item.comments ?? item.commentCount ?? item.numComments,
        ),
        shares: toNonNegativeInt32(
          item.shares ?? item.reposts ?? item.numReposts,
        ),
        saves: null,
        adActiveDays: null,
        adEuReach: null,
      });
    }

    const finalized = finalizeNormalizedPosts(posts, { since, limit });
    // ScrapeCreators LinkedIn list endpoints omit engagement counts; hydrate the
    // newest unmeasured posts via /v1/linkedin/post (bounded & fail-open) so
    // baselines and breakouts work cleanly for LinkedIn accounts.
    const toHydrate = finalized
      .filter(
        (post) =>
          post.likes === null &&
          post.comments === null &&
          post.postUrl !== profileUrl,
      )
      .slice(0, 12);
    if (toHydrate.length > 0) {
      await Promise.all(
        toHydrate.map(async (post) => {
          try {
            const detail = await this.requestJson(
              "linkedin",
              "/v1/linkedin/post",
              { url: post.postUrl },
              apiKey,
              linkedinPostDetailSchema,
            );
            providerUnitsUsed += 1;
            const likes = toNonNegativeInt32(
              detail.likeCount ?? detail.likes ?? detail.reactionCount,
            );
            const comments = toNonNegativeInt32(
              detail.commentCount ??
                (Array.isArray(detail.comments) ? undefined : detail.comments),
            );
            if (likes !== null) post.likes = likes;
            if (comments !== null) post.comments = comments;
            if (!post.thumbnailUrl) {
              post.thumbnailUrl =
                sanitizeHttpUrl(detail.image) ?? sanitizeHttpUrl(detail.media);
            }
            if (post.format === "text") {
              if (detail.images && detail.images.length > 1) {
                post.format = "carousel";
              } else if (
                (detail.images && detail.images.length === 1) ||
                detail.image ||
                detail.media
              ) {
                post.format = "image";
              }
            }
          } catch {
            // Fail-open: keep the list-level post even if per-post enrichment fails.
          }
        }),
      );
    }

    return {
      provider: this.id,
      platform: "linkedin",
      account,
      posts: finalized,
      providerUnitsUsed,
    };
  }

  private async fetchFacebook(
    handle: string,
    limit: number,
    since: Date | undefined,
    apiKey: string,
  ): Promise<TrendFetchResult> {
    const profileUrl = `https://www.facebook.com/${encodeURIComponent(handle)}`;
    const data = await this.requestJson(
      "facebook",
      "/v1/facebook/profile/posts",
      { url: profileUrl },
      apiKey,
      facebookResponseSchema,
    );
    const items = data.posts ?? data.data ?? [];
    const allowedHosts = PLATFORM_URL_HOSTS.facebook;

    const account: TrendAccountSnapshot = {
      canonicalHandle: handle,
      externalAccountId: idToString(data.page?.id),
      displayName: nonEmptyString(data.page?.name),
      profileUrl:
        sanitizeHttpUrl(data.page?.url, { allowedHosts }) ?? profileUrl,
      followerCount: toNonNegativeInt(data.page?.followers),
    };

    const posts: NormalizedTrendPost[] = [];
    for (const item of items) {
      const externalPostId = idToString(item.id) ?? idToString(item.post_id);
      const publishedAt = parseFlexibleDate(
        item.publish_time ?? item.created_time ?? item.publishedAt,
      );
      if (!externalPostId || !publishedAt) continue;

      const kind = (item.type ?? "").toLowerCase();
      let format: TrendPostFormat = "text";
      if (item.is_video || kind.includes("video") || kind.includes("reel")) {
        format = "short_video";
      } else if (kind.includes("album") || kind.includes("carousel")) {
        format = "carousel";
      } else if (kind.includes("photo") || kind.includes("image")) {
        format = "image";
      }

      posts.push({
        externalPostId,
        postUrl:
          sanitizeHttpUrl(item.permalink, { allowedHosts }) ??
          sanitizeHttpUrl(item.url, { allowedHosts }) ??
          profileUrl,
        publishedAt,
        format,
        caption: clipCaption(item.text ?? item.message ?? item.caption),
        thumbnailUrl:
          sanitizeHttpUrl(item.thumbnail_url) ??
          sanitizeHttpUrl(item.thumbnailUrl),
        durationSec: toNonNegativeInt32(item.duration),
        views: toNonNegativeInt(item.views ?? item.video_view_count),
        likes: toNonNegativeInt32(item.likes ?? item.reaction_count),
        comments: toNonNegativeInt32(item.comments ?? item.comment_count),
        shares: toNonNegativeInt32(item.shares ?? item.share_count),
        saves: null,
        adActiveDays: null,
        adEuReach: null,
      });
    }

    return {
      provider: this.id,
      platform: "facebook",
      account,
      posts: finalizeNormalizedPosts(posts, { since, limit }),
      providerUnitsUsed: 1,
    };
  }

  private async fetchYouTube(
    handle: string,
    externalAccountId: string | null | undefined,
    limit: number,
    since: Date | undefined,
    apiKey: string,
  ): Promise<TrendFetchResult> {
    const channelId =
      externalAccountId && isYouTubeChannelId(externalAccountId)
        ? externalAccountId
        : isYouTubeChannelId(handle)
          ? handle
          : null;
    const params: Record<string, string> = channelId
      ? { channelId, sort: "latest" }
      : { handle, sort: "latest" };

    const data = await this.requestJson(
      "youtube",
      "/v1/youtube/channel-videos",
      params,
      apiKey,
      youtubeFallbackResponseSchema,
    );
    const items = data.videos ?? data.data ?? [];
    const firstChannel = items[0]?.channel;
    const allowedHosts = PLATFORM_URL_HOSTS.youtube;

    const account: TrendAccountSnapshot = {
      canonicalHandle: handle,
      externalAccountId:
        idToString(data.channel?.id) ??
        idToString(firstChannel?.id) ??
        channelId,
      displayName:
        nonEmptyString(data.channel?.name) ??
        nonEmptyString(firstChannel?.title) ??
        nonEmptyString(firstChannel?.name),
      profileUrl:
        sanitizeHttpUrl(data.channel?.url, { allowedHosts }) ??
        (channelId
          ? `https://www.youtube.com/channel/${encodeURIComponent(channelId)}`
          : `https://www.youtube.com/@${encodeURIComponent(handle)}`),
      followerCount: toNonNegativeInt(data.channel?.subscriberCount),
    };

    const posts: NormalizedTrendPost[] = [];
    for (const item of items) {
      const externalPostId =
        nonEmptyString(item.videoId) ?? idToString(item.id);
      const publishedAt = parseFlexibleDate(
        item.publishedAt ?? item.publishedTime ?? item.publishDate,
      );
      if (!externalPostId || !publishedAt) continue;

      const durationSec =
        toNonNegativeInt32(item.lengthSeconds ?? item.durationSec) ??
        (typeof item.duration === "string"
          ? (parseIsoDurationSec(item.duration) ??
            toNonNegativeInt32(item.duration))
          : toNonNegativeInt32(item.duration));

      const format: TrendPostFormat =
        durationSec !== null && durationSec <= 60
          ? "short_video"
          : "long_video";

      const captionParts = [
        nonEmptyString(item.title),
        nonEmptyString(item.description),
      ].filter((part): part is string => part !== null);

      posts.push({
        externalPostId,
        postUrl:
          sanitizeHttpUrl(item.url, { allowedHosts }) ??
          `https://www.youtube.com/watch?v=${encodeURIComponent(externalPostId)}`,
        publishedAt,
        format,
        caption: clipCaption(captionParts.join("\n\n")),
        thumbnailUrl:
          sanitizeHttpUrl(item.thumbnailUrl) ?? sanitizeHttpUrl(item.thumbnail),
        durationSec,
        views: toNonNegativeInt(
          item.viewCountInt ?? item.viewCount ?? item.views,
        ),
        likes: toNonNegativeInt32(item.likeCount ?? item.likes),
        comments: toNonNegativeInt32(item.commentCount ?? item.comments),
        shares: null,
        saves: null,
        adActiveDays: null,
        adEuReach: null,
      });
    }

    return {
      provider: this.id,
      platform: "youtube",
      account,
      posts: finalizeNormalizedPosts(posts, { since, limit }),
      providerUnitsUsed: 1,
    };
  }

  async fetchTranscript(
    input: TrendTranscriptInput,
  ): Promise<TrendTranscriptResult> {
    if (!Object.hasOwn(TRANSCRIPT_ENDPOINTS, input.platform)) {
      throw new TrendProviderError({
        provider: this.id,
        platform: input.platform,
        code: "unsupported_platform",
        retryable: false,
        providerFailure: false,
        message: `ScrapeCreatorsTrendProvider does not support transcripts for "${input.platform}"`,
      });
    }

    const apiKey = this.resolveApiKey();
    if (!apiKey) {
      throw new TrendProviderError({
        provider: this.id,
        platform: input.platform,
        code: "not_configured",
        retryable: false,
        providerFailure: false,
        message: "SCRAPECREATORS_API_KEY is not configured",
      });
    }

    const safePostUrl = sanitizeHttpUrl(input.postUrl, {
      httpsOnly: true,
      allowedHosts: PLATFORM_URL_HOSTS[input.platform],
    });
    if (!safePostUrl) {
      throw new TrendProviderError({
        provider: this.id,
        platform: input.platform,
        code: "not_found",
        status: 400,
        retryable: false,
        providerFailure: false,
        message: `Invalid ${input.platform} transcript URL`,
      });
    }

    const data = await this.requestJson(
      input.platform,
      TRANSCRIPT_ENDPOINTS[input.platform],
      { url: safePostUrl },
      apiKey,
      transcriptResponseSchema,
    );

    let rawText: string | null =
      nonEmptyString(data.transcript_only_text) ?? nonEmptyString(data.text);

    if (!rawText && typeof data.transcript === "string") {
      rawText = nonEmptyString(data.transcript);
    }
    if (!rawText && Array.isArray(data.transcript)) {
      const joined = data.transcript
        .map((chunk) => nonEmptyString(chunk.text))
        .filter((chunk): chunk is string => chunk !== null)
        .join(" ");
      rawText = nonEmptyString(joined);
    }
    if (!rawText && Array.isArray(data.transcripts)) {
      const joined = data.transcripts
        .map((chunk) => nonEmptyString(chunk.text))
        .filter((chunk): chunk is string => chunk !== null)
        .join(" ");
      rawText = nonEmptyString(joined);
    }

    return {
      provider: this.id,
      transcript: clipCaption(rawText, TRANSCRIPT_MAX_CHARS),
      providerUnitsUsed: 1,
    };
  }
}
