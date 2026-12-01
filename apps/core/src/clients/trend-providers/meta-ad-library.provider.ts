import {
  type MetaAd,
  MetaAdLibraryError,
  MetaAdLibraryNotConfiguredError,
  metaAdLibraryAdUrl,
  metaAdLibraryConfigured,
  metaAdLibraryPageUrl,
  searchMetaAds,
} from "@/clients/meta-ad-library.client";

import {
  canonicalizeTrendHandle,
  clampLimit,
  classifyHttpStatusError,
  clipCaption,
  finalizeNormalizedPosts,
  MAX_PG_INT32,
  nonEmptyString,
  normalizeFetchFailure,
  parseFlexibleDate,
  toNonNegativeInt,
} from "./normalize.js";
import {
  type NormalizedTrendPost,
  type TrendDataProvider,
  type TrendFetchPostsInput,
  type TrendFetchResult,
  TrendProviderError,
} from "./types.js";

const DEFAULT_LOOKBACK_DAYS = 90;
const MS_PER_DAY = 86_400_000;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

export interface MetaAdLibraryTrendProviderDeps {
  isConfigured: () => boolean;
  searchAds: typeof searchMetaAds;
}

export interface MetaAdLibraryTrendProviderOptions {
  deps?: MetaAdLibraryTrendProviderDeps;
  now?: () => number;
}

function computeAdActiveDays(
  startedAt: Date | null,
  stoppedAt: Date | null,
  nowMs: number,
): number | null {
  if (!startedAt) return null;
  const endMs = stoppedAt ? stoppedAt.getTime() : nowMs;
  const elapsedMs = Math.max(0, endMs - startedAt.getTime());
  return Math.min(
    MAX_PG_INT32,
    Math.max(1, Math.floor(elapsedMs / MS_PER_DAY) + 1),
  );
}

function normalizeMetaAd(
  ad: MetaAd,
  fallbackPublishedAt: Date,
  nowMs: number,
): NormalizedTrendPost {
  const startedAt = parseFlexibleDate(ad.startedAt);
  const stoppedAt = parseFlexibleDate(ad.stoppedAt);
  const publishedAt = startedAt ?? fallbackPublishedAt;
  const captionParts = [
    nonEmptyString(ad.title),
    nonEmptyString(ad.body),
  ].filter((part): part is string => part !== null);

  return {
    externalPostId: ad.id,
    postUrl: metaAdLibraryAdUrl(ad.id),
    publishedAt,
    format: "ad",
    caption: clipCaption(captionParts.join("\n\n")),
    thumbnailUrl: null,
    durationSec: null,
    views: null,
    likes: null,
    comments: null,
    shares: null,
    saves: null,
    adActiveDays: computeAdActiveDays(startedAt, stoppedAt, nowMs),
    adEuReach: toNonNegativeInt(ad.euReach),
  };
}

export class MetaAdLibraryTrendProvider implements TrendDataProvider {
  readonly id = "meta_ad_library" as const;
  readonly platforms = ["meta_ads"] as const;

  private readonly deps: MetaAdLibraryTrendProviderDeps;
  private readonly now: () => number;

  constructor(options: MetaAdLibraryTrendProviderOptions = {}) {
    this.deps = options.deps ?? {
      isConfigured: metaAdLibraryConfigured,
      searchAds: searchMetaAds,
    };
    this.now = options.now ?? (() => Date.now());
  }

  isConfigured(): boolean {
    return this.deps.isConfigured();
  }

  async fetchAccountPosts(
    input: TrendFetchPostsInput,
  ): Promise<TrendFetchResult> {
    if (input.platform !== "meta_ads") {
      throw new TrendProviderError({
        provider: this.id,
        platform: input.platform,
        code: "unsupported_platform",
        retryable: false,
        providerFailure: false,
        message: `MetaAdLibraryTrendProvider does not support platform "${input.platform}"`,
      });
    }

    if (!this.isConfigured()) {
      throw new TrendProviderError({
        provider: this.id,
        platform: "meta_ads",
        code: "not_configured",
        retryable: false,
        providerFailure: false,
        message: "META_AD_LIBRARY_ACCESS_TOKEN is not configured",
      });
    }

    const canonicalHandle = canonicalizeTrendHandle("meta_ads", input.handle);
    const searchName = nonEmptyString(input.displayName) ?? canonicalHandle;
    if (!searchName) {
      throw new TrendProviderError({
        provider: this.id,
        platform: "meta_ads",
        code: "not_found",
        status: 404,
        retryable: false,
        providerFailure: false,
        message: "Empty advertiser name or Facebook handle",
      });
    }

    const nowMs = this.now();
    const since =
      input.since ?? new Date(nowMs - DEFAULT_LOOKBACK_DAYS * MS_PER_DAY);
    const limit = clampLimit(input.limit, DEFAULT_LIMIT, MAX_LIMIT);

    let ads: MetaAd[];
    try {
      ads = await this.deps.searchAds({
        name: searchName,
        facebookHandle: canonicalHandle || null,
        since,
      });
    } catch (error) {
      if (error instanceof MetaAdLibraryNotConfiguredError) {
        throw new TrendProviderError({
          provider: this.id,
          platform: "meta_ads",
          code: "not_configured",
          retryable: false,
          providerFailure: false,
          message: "META_AD_LIBRARY_ACCESS_TOKEN is not configured",
          cause: error,
        });
      }
      if (error instanceof MetaAdLibraryError) {
        throw classifyHttpStatusError({
          provider: this.id,
          platform: "meta_ads",
          status: error.status,
        });
      }
      throw normalizeFetchFailure({
        provider: this.id,
        platform: "meta_ads",
        error,
      });
    }

    const firstAd = ads[0];
    const pageId = firstAd?.pageId ?? nonEmptyString(input.externalAccountId);
    const account = {
      canonicalHandle: canonicalHandle || searchName.toLowerCase(),
      externalAccountId: pageId,
      displayName: firstAd?.pageName ?? nonEmptyString(input.displayName),
      profileUrl: pageId ? metaAdLibraryPageUrl(pageId) : null,
      followerCount: null,
    };

    const normalized = ads.map((ad) => normalizeMetaAd(ad, since, nowMs));

    return {
      provider: this.id,
      platform: "meta_ads",
      account,
      posts: finalizeNormalizedPosts(normalized, {
        since: input.since,
        limit,
      }),
      providerUnitsUsed: 1,
    };
  }
}
