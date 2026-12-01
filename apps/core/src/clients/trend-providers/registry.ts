import { ApifyTrendProvider } from "./apify.provider.js";
import {
  TrendProviderCircuitBreaker,
  type TrendProviderCircuitBreakerOptions,
} from "./circuit-breaker.js";
import { MetaAdLibraryTrendProvider } from "./meta-ad-library.provider.js";
import { normalizeFetchFailure } from "./normalize.js";
import { ScrapeCreatorsTrendProvider } from "./scrapecreators.provider.js";
import {
  isProviderFailureError,
  TREND_PLATFORMS,
  type TrendDataProvider,
  type TrendFetchPostsInput,
  type TrendFetchResult,
  type TrendPlatform,
  type TrendProviderError,
  type TrendProviderErrorCode,
  type TrendProviderId,
  type TrendTranscriptInput,
  type TrendTranscriptPlatform,
  type TrendTranscriptResult,
} from "./types.js";
import { YouTubeTrendProvider } from "./youtube.provider.js";

/**
 * Default routing order per platform:
 * - Official APIs first (`youtube_official`, `meta_ad_library`).
 * - ScrapeCreators primary for social platforms and YouTube fallback.
 * - Apify fallback when ScrapeCreators is unconfigured, open, or failing.
 */
export const PLATFORM_PROVIDER_ORDER: Record<
  TrendPlatform,
  readonly TrendProviderId[]
> = {
  youtube: ["youtube_official", "scrapecreators"],
  meta_ads: ["meta_ad_library"],
  tiktok: ["scrapecreators", "apify"],
  instagram: ["scrapecreators", "apify"],
  x: ["scrapecreators", "apify"],
  linkedin: ["scrapecreators", "apify"],
  facebook: ["scrapecreators", "apify"],
};

export interface OpenCircuitInfo {
  provider: TrendProviderId;
  openUntil: Date | null;
}

export type TrendRegistryFetchResult =
  | {
      status: "ok";
      result: TrendFetchResult;
      attemptedProviders: TrendProviderId[];
    }
  | {
      status: "not_configured";
      platform: TrendPlatform;
      reason: string;
    }
  | {
      status: "circuit_open";
      platform: TrendPlatform;
      providers: OpenCircuitInfo[];
    }
  | {
      status: "error";
      platform: TrendPlatform;
      provider: TrendProviderId;
      code: TrendProviderErrorCode;
      message: string;
      statusCode: number | null;
      retryable: boolean;
      attemptedProviders: TrendProviderId[];
    };

export type TrendRegistryTranscriptResult =
  | {
      status: "ok";
      result: TrendTranscriptResult;
      attemptedProviders: TrendProviderId[];
    }
  | {
      status: "not_configured";
      platform: TrendTranscriptPlatform;
      reason: string;
    }
  | {
      status: "circuit_open";
      platform: TrendTranscriptPlatform;
      providers: OpenCircuitInfo[];
    }
  | {
      status: "error";
      platform: TrendTranscriptPlatform;
      provider: TrendProviderId;
      code: TrendProviderErrorCode;
      message: string;
      statusCode: number | null;
      retryable: boolean;
      attemptedProviders: TrendProviderId[];
    };

export interface TrendProviderRegistryOptions {
  providers: readonly TrendDataProvider[];
  circuitBreaker?: TrendProviderCircuitBreaker;
}

export class TrendProviderRegistry {
  private readonly providersById = new Map<
    TrendProviderId,
    TrendDataProvider
  >();
  readonly circuitBreaker: TrendProviderCircuitBreaker;

  constructor(options: TrendProviderRegistryOptions) {
    for (const provider of options.providers) {
      this.providersById.set(provider.id, provider);
    }
    this.circuitBreaker =
      options.circuitBreaker ?? new TrendProviderCircuitBreaker();
  }

  getProvidersForPlatform(platform: TrendPlatform): TrendDataProvider[] {
    const orderedIds = PLATFORM_PROVIDER_ORDER[platform];
    const resolved: TrendDataProvider[] = [];
    const seen = new Set<TrendProviderId>();

    for (const id of orderedIds) {
      const provider = this.providersById.get(id);
      if (provider && provider.platforms.includes(platform)) {
        resolved.push(provider);
        seen.add(id);
      }
    }

    for (const provider of this.providersById.values()) {
      if (!seen.has(provider.id) && provider.platforms.includes(platform)) {
        resolved.push(provider);
      }
    }

    return resolved;
  }

  isPlatformConfigured(platform: TrendPlatform): boolean {
    return this.getProvidersForPlatform(platform).some((provider) =>
      provider.isConfigured(),
    );
  }

  getConfiguredPlatforms(): TrendPlatform[] {
    return TREND_PLATFORMS.filter((platform) =>
      this.isPlatformConfigured(platform),
    );
  }

  async fetchAccountPosts(
    input: TrendFetchPostsInput,
  ): Promise<TrendRegistryFetchResult> {
    const configured = this.getProvidersForPlatform(input.platform).filter(
      (provider) => provider.isConfigured(),
    );

    if (configured.length === 0) {
      return {
        status: "not_configured",
        platform: input.platform,
        reason: `No trend data provider is configured for platform "${input.platform}"`,
      };
    }

    const attemptedProviders: TrendProviderId[] = [];
    const openCircuits: OpenCircuitInfo[] = [];
    let lastError: TrendProviderError | null = null;

    for (const provider of configured) {
      const breakerState = this.circuitBreaker.getState(
        provider.id,
        input.platform,
      );
      if (breakerState.isOpen) {
        openCircuits.push({
          provider: provider.id,
          openUntil: breakerState.openUntil,
        });
        continue;
      }

      attemptedProviders.push(provider.id);
      try {
        const result = await provider.fetchAccountPosts(input);
        this.circuitBreaker.recordSuccess(provider.id, input.platform);
        return {
          status: "ok",
          result,
          attemptedProviders,
        };
      } catch (error) {
        const normalized = normalizeFetchFailure({
          provider: provider.id,
          platform: input.platform,
          error,
        });

        if (normalized.code === "not_configured") {
          continue;
        }

        if (isProviderFailureError(normalized)) {
          this.circuitBreaker.recordFailure(
            provider.id,
            input.platform,
            normalized,
          );
          lastError = normalized;
          continue;
        }

        // Account-level errors (not_found, private_account, unsupported_platform)
        // do not trip the provider circuit breaker or burn fallback credits.
        return {
          status: "error",
          platform: input.platform,
          provider: provider.id,
          code: normalized.code,
          message: normalized.message,
          statusCode: normalized.status,
          retryable: normalized.retryable,
          attemptedProviders,
        };
      }
    }

    if (lastError) {
      return {
        status: "error",
        platform: input.platform,
        provider: lastError.provider,
        code: lastError.code,
        message: lastError.message,
        statusCode: lastError.status,
        retryable: lastError.retryable,
        attemptedProviders,
      };
    }

    if (openCircuits.length > 0) {
      return {
        status: "circuit_open",
        platform: input.platform,
        providers: openCircuits,
      };
    }

    return {
      status: "not_configured",
      platform: input.platform,
      reason: `No trend data provider is configured for platform "${input.platform}"`,
    };
  }

  async fetchTranscript(
    input: TrendTranscriptInput,
  ): Promise<TrendRegistryTranscriptResult> {
    const candidates = this.getProvidersForPlatform(input.platform).filter(
      (
        provider,
      ): provider is TrendDataProvider & {
        fetchTranscript: NonNullable<TrendDataProvider["fetchTranscript"]>;
      } =>
        typeof provider.fetchTranscript === "function" &&
        provider.isConfigured(),
    );

    if (candidates.length === 0) {
      return {
        status: "not_configured",
        platform: input.platform,
        reason: `No transcript provider is configured for platform "${input.platform}"`,
      };
    }

    const attemptedProviders: TrendProviderId[] = [];
    const openCircuits: OpenCircuitInfo[] = [];
    let lastError: TrendProviderError | null = null;

    for (const provider of candidates) {
      const breakerState = this.circuitBreaker.getState(
        provider.id,
        input.platform,
      );
      if (breakerState.isOpen) {
        openCircuits.push({
          provider: provider.id,
          openUntil: breakerState.openUntil,
        });
        continue;
      }

      attemptedProviders.push(provider.id);
      try {
        const result = await provider.fetchTranscript(input);
        this.circuitBreaker.recordSuccess(provider.id, input.platform);
        return {
          status: "ok",
          result,
          attemptedProviders,
        };
      } catch (error) {
        const normalized = normalizeFetchFailure({
          provider: provider.id,
          platform: input.platform,
          error,
        });

        if (normalized.code === "not_configured") {
          continue;
        }

        if (isProviderFailureError(normalized)) {
          this.circuitBreaker.recordFailure(
            provider.id,
            input.platform,
            normalized,
          );
          lastError = normalized;
          continue;
        }

        return {
          status: "error",
          platform: input.platform,
          provider: provider.id,
          code: normalized.code,
          message: normalized.message,
          statusCode: normalized.status,
          retryable: normalized.retryable,
          attemptedProviders,
        };
      }
    }

    if (lastError) {
      return {
        status: "error",
        platform: input.platform,
        provider: lastError.provider,
        code: lastError.code,
        message: lastError.message,
        statusCode: lastError.status,
        retryable: lastError.retryable,
        attemptedProviders,
      };
    }

    if (openCircuits.length > 0) {
      return {
        status: "circuit_open",
        platform: input.platform,
        providers: openCircuits,
      };
    }

    return {
      status: "not_configured",
      platform: input.platform,
      reason: `No transcript provider is configured for platform "${input.platform}"`,
    };
  }
}

export function createDefaultTrendProviderRegistry(
  circuitBreakerOptions?: TrendProviderCircuitBreakerOptions,
): TrendProviderRegistry {
  return new TrendProviderRegistry({
    providers: [
      new YouTubeTrendProvider(),
      new MetaAdLibraryTrendProvider(),
      new ScrapeCreatorsTrendProvider(),
      new ApifyTrendProvider(),
    ],
    circuitBreaker: new TrendProviderCircuitBreaker(circuitBreakerOptions),
  });
}
