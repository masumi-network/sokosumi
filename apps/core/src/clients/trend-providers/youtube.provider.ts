import { z } from "zod";

import { getEnv } from "@/config/env";

import {
  canonicalizeTrendHandle,
  clampLimit,
  classifyHttpStatusError,
  clipCaption,
  finalizeNormalizedPosts,
  isYouTubeChannelId,
  MAX_PROVIDER_ERROR_BYTES,
  MAX_PROVIDER_RESPONSE_BYTES,
  nonEmptyString,
  normalizeFetchFailure,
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
  type TrendDataProvider,
  type TrendFetchPostsInput,
  type TrendFetchResult,
  TrendProviderError,
} from "./types.js";

const YOUTUBE_API_BASE = "https://www.googleapis.com/youtube/v3";
const YOUTUBE_TIMEOUT_MS = 15_000;
const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 50;
const SHORT_VIDEO_MAX_SEC = 60;

const youtubeErrorBodySchema = z.object({
  error: z
    .object({
      code: z.number().optional(),
      message: z.string().optional(),
      errors: z
        .array(
          z.object({
            reason: z.string().optional(),
          }),
        )
        .optional(),
    })
    .optional(),
});

const youtubeChannelItemSchema = z.object({
  id: z.string().min(1),
  snippet: z
    .object({
      title: z.string().optional(),
      customUrl: z.string().optional(),
    })
    .optional(),
  contentDetails: z
    .object({
      relatedPlaylists: z
        .object({
          uploads: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
  statistics: z
    .object({
      subscriberCount: z.union([z.string(), z.number()]).optional(),
    })
    .optional(),
});

const youtubeChannelsResponseSchema = z.object({
  items: z.array(youtubeChannelItemSchema).optional(),
});

const youtubePlaylistItemSchema = z.object({
  snippet: z
    .object({
      publishedAt: z.string().optional(),
      resourceId: z
        .object({
          videoId: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
  contentDetails: z
    .object({
      videoId: z.string().optional(),
      videoPublishedAt: z.string().optional(),
    })
    .optional(),
});

const youtubePlaylistItemsResponseSchema = z.object({
  items: z.array(youtubePlaylistItemSchema).optional(),
});

const youtubeThumbnailSchema = z.object({
  url: z.string().optional(),
});

const youtubeVideoItemSchema = z.object({
  id: z.string().min(1),
  snippet: z
    .object({
      publishedAt: z.string().optional(),
      title: z.string().optional(),
      description: z.string().optional(),
      thumbnails: z
        .object({
          maxres: youtubeThumbnailSchema.optional(),
          standard: youtubeThumbnailSchema.optional(),
          high: youtubeThumbnailSchema.optional(),
          medium: youtubeThumbnailSchema.optional(),
          default: youtubeThumbnailSchema.optional(),
        })
        .optional(),
    })
    .optional(),
  contentDetails: z
    .object({
      duration: z.string().optional(),
    })
    .optional(),
  statistics: z
    .object({
      viewCount: z.union([z.string(), z.number()]).optional(),
      likeCount: z.union([z.string(), z.number()]).optional(),
      commentCount: z.union([z.string(), z.number()]).optional(),
    })
    .optional(),
});

const youtubeVideosResponseSchema = z.object({
  items: z.array(youtubeVideoItemSchema).optional(),
});

export interface YouTubeTrendProviderOptions {
  apiKey?: string | (() => string | undefined);
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  timeoutMs?: number;
}

export class YouTubeTrendProvider implements TrendDataProvider {
  readonly id = "youtube_official" as const;
  readonly platforms = ["youtube"] as const;

  private readonly resolveApiKey: () => string | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(options: YouTubeTrendProviderOptions = {}) {
    if (typeof options.apiKey === "function") {
      this.resolveApiKey = options.apiKey;
    } else if (typeof options.apiKey === "string") {
      const trimmed = options.apiKey.trim();
      this.resolveApiKey = () => (trimmed ? trimmed : undefined);
    } else {
      this.resolveApiKey = () => getEnv().YOUTUBE_DATA_API_KEY;
    }
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.baseUrl = (options.baseUrl ?? YOUTUBE_API_BASE).replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? YOUTUBE_TIMEOUT_MS;
  }

  isConfigured(): boolean {
    return Boolean(this.resolveApiKey());
  }

  private async requestJson<T>(
    path: string,
    params: Record<string, string>,
    apiKey: string,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const url = new URL(`${this.baseUrl}/${path}`);
    url.search = new URLSearchParams(params).toString();

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        headers: {
          accept: "application/json",
          "x-goog-api-key": apiKey,
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw normalizeFetchFailure({
        provider: this.id,
        platform: "youtube",
        error,
      });
    }

    if (!response.ok) {
      let detail: string | undefined;
      let isQuotaExceeded = false;
      try {
        const errorJson = await readBoundedJson(response, {
          maxBytes: MAX_PROVIDER_ERROR_BYTES,
          provider: this.id,
          platform: "youtube",
        });
        const parsedError = youtubeErrorBodySchema.safeParse(errorJson);
        if (parsedError.success) {
          const reasons =
            parsedError.data.error?.errors
              ?.map((entry) => entry.reason)
              .filter(Boolean) ?? [];
          isQuotaExceeded = reasons.some(
            (reason) =>
              reason === "quotaExceeded" ||
              reason === "dailyLimitExceeded" ||
              reason === "rateLimitExceeded",
          );
          detail = sanitizeErrorDetail(parsedError.data.error?.message, [
            apiKey,
          ]);
        }
      } catch {
        // Ignore unreadable or oversized error bodies; HTTP status still classifies cleanly.
      }

      if (isQuotaExceeded) {
        throw new TrendProviderError({
          provider: this.id,
          platform: "youtube",
          code: "rate_limited",
          status: response.status,
          retryable: true,
          providerFailure: true,
          message: `YouTube Data API quota exceeded (${response.status})`,
        });
      }

      throw classifyHttpStatusError({
        provider: this.id,
        platform: "youtube",
        status: response.status,
        detail,
      });
    }

    const rawJson = await readBoundedJson(response, {
      maxBytes: MAX_PROVIDER_RESPONSE_BYTES,
      provider: this.id,
      platform: "youtube",
    });

    const parsed = schema.safeParse(rawJson);
    if (!parsed.success) {
      throw new TrendProviderError({
        provider: this.id,
        platform: "youtube",
        code: "invalid_response",
        status: response.status,
        retryable: false,
        providerFailure: true,
        message: "YouTube Data API response did not match expected schema",
        cause: parsed.error,
      });
    }
    return parsed.data;
  }

  async fetchAccountPosts(
    input: TrendFetchPostsInput,
  ): Promise<TrendFetchResult> {
    if (input.platform !== "youtube") {
      throw new TrendProviderError({
        provider: this.id,
        platform: input.platform,
        code: "unsupported_platform",
        retryable: false,
        providerFailure: false,
        message: `YouTubeTrendProvider does not support platform "${input.platform}"`,
      });
    }

    const apiKey = this.resolveApiKey();
    if (!apiKey) {
      throw new TrendProviderError({
        provider: this.id,
        platform: "youtube",
        code: "not_configured",
        retryable: false,
        providerFailure: false,
        message: "YOUTUBE_DATA_API_KEY is not configured",
      });
    }

    const canonicalHandle = canonicalizeTrendHandle("youtube", input.handle);
    const channelIdCandidate = nonEmptyString(input.externalAccountId);
    const lookupById =
      channelIdCandidate && isYouTubeChannelId(channelIdCandidate)
        ? channelIdCandidate
        : isYouTubeChannelId(canonicalHandle)
          ? canonicalHandle
          : null;

    if (!lookupById && !canonicalHandle) {
      throw new TrendProviderError({
        provider: this.id,
        platform: "youtube",
        code: "not_found",
        status: 404,
        retryable: false,
        providerFailure: false,
        message: "Empty or invalid YouTube handle",
      });
    }

    const limit = clampLimit(input.limit, DEFAULT_LIMIT, MAX_LIMIT);
    let providerUnitsUsed = 0;

    const channelParams: Record<string, string> = {
      part: "snippet,contentDetails,statistics",
    };
    if (lookupById) {
      channelParams.id = lookupById;
    } else {
      channelParams.forHandle = canonicalHandle;
    }

    const channelsData = await this.requestJson(
      "channels",
      channelParams,
      apiKey,
      youtubeChannelsResponseSchema,
    );
    providerUnitsUsed += 1;

    const channel = channelsData.items?.[0];
    if (!channel) {
      throw new TrendProviderError({
        provider: this.id,
        platform: "youtube",
        code: "not_found",
        status: 404,
        retryable: false,
        providerFailure: false,
        message: `YouTube channel not found for "${canonicalHandle || lookupById}"`,
      });
    }

    const customHandle = channel.snippet?.customUrl
      ? canonicalizeTrendHandle("youtube", channel.snippet.customUrl)
      : "";
    const resolvedHandle = customHandle || canonicalHandle || channel.id;
    const profileUrl = customHandle
      ? `https://www.youtube.com/@${encodeURIComponent(customHandle)}`
      : `https://www.youtube.com/channel/${encodeURIComponent(channel.id)}`;

    const account = {
      canonicalHandle: resolvedHandle,
      externalAccountId: channel.id,
      displayName: nonEmptyString(channel.snippet?.title),
      profileUrl,
      followerCount: toNonNegativeInt(channel.statistics?.subscriberCount),
    };

    const uploadsPlaylistId = nonEmptyString(
      channel.contentDetails?.relatedPlaylists?.uploads,
    );
    if (!uploadsPlaylistId) {
      return {
        provider: this.id,
        platform: "youtube",
        account,
        posts: [],
        providerUnitsUsed,
      };
    }

    const playlistData = await this.requestJson(
      "playlistItems",
      {
        part: "snippet,contentDetails",
        playlistId: uploadsPlaylistId,
        maxResults: String(limit),
      },
      apiKey,
      youtubePlaylistItemsResponseSchema,
    );
    providerUnitsUsed += 1;

    const sinceMs = input.since?.getTime();
    const videoIds: string[] = [];
    const seenIds = new Set<string>();
    for (const item of playlistData.items ?? []) {
      const videoId = nonEmptyString(
        item.contentDetails?.videoId ?? item.snippet?.resourceId?.videoId,
      );
      if (!videoId || seenIds.has(videoId)) continue;
      const itemPublishedAt = parseFlexibleDate(
        item.contentDetails?.videoPublishedAt ?? item.snippet?.publishedAt,
      );
      if (
        sinceMs !== undefined &&
        itemPublishedAt !== null &&
        itemPublishedAt.getTime() < sinceMs
      ) {
        continue;
      }
      seenIds.add(videoId);
      videoIds.push(videoId);
    }

    if (videoIds.length === 0) {
      return {
        provider: this.id,
        platform: "youtube",
        account,
        posts: [],
        providerUnitsUsed,
      };
    }

    const videosData = await this.requestJson(
      "videos",
      {
        part: "snippet,contentDetails,statistics",
        id: videoIds.slice(0, MAX_LIMIT).join(","),
      },
      apiKey,
      youtubeVideosResponseSchema,
    );
    providerUnitsUsed += 1;

    const normalized: NormalizedTrendPost[] = [];
    for (const video of videosData.items ?? []) {
      const publishedAt = parseFlexibleDate(video.snippet?.publishedAt);
      if (!publishedAt) continue;

      const durationSec = parseIsoDurationSec(video.contentDetails?.duration);
      const format =
        durationSec !== null && durationSec <= SHORT_VIDEO_MAX_SEC
          ? "short_video"
          : "long_video";

      const postUrl =
        format === "short_video"
          ? `https://www.youtube.com/shorts/${encodeURIComponent(video.id)}`
          : `https://www.youtube.com/watch?v=${encodeURIComponent(video.id)}`;

      const captionParts = [
        nonEmptyString(video.snippet?.title),
        nonEmptyString(video.snippet?.description),
      ].filter((part): part is string => part !== null);

      const thumbnails = video.snippet?.thumbnails;
      const thumbnailUrl =
        sanitizeHttpUrl(thumbnails?.high?.url) ??
        sanitizeHttpUrl(thumbnails?.medium?.url) ??
        sanitizeHttpUrl(thumbnails?.standard?.url) ??
        sanitizeHttpUrl(thumbnails?.maxres?.url) ??
        sanitizeHttpUrl(thumbnails?.default?.url);

      normalized.push({
        externalPostId: video.id,
        postUrl,
        publishedAt,
        format,
        caption: clipCaption(captionParts.join("\n\n")),
        thumbnailUrl,
        durationSec,
        views: toNonNegativeInt(video.statistics?.viewCount),
        likes: toNonNegativeInt32(video.statistics?.likeCount),
        comments: toNonNegativeInt32(video.statistics?.commentCount),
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
      posts: finalizeNormalizedPosts(normalized, {
        since: input.since,
        limit,
      }),
      providerUnitsUsed,
    };
  }
}
