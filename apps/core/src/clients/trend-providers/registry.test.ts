import { describe, expect, it, vi } from "vitest";

import { TrendProviderCircuitBreaker } from "./circuit-breaker.js";
import { TrendProviderRegistry } from "./registry.js";
import { ScrapeCreatorsTrendProvider } from "./scrapecreators.provider.js";
import {
  type TrendDataProvider,
  type TrendFetchResult,
  type TrendPlatform,
  TrendProviderError,
  type TrendProviderId,
} from "./types.js";

function makeResult(
  provider: TrendProviderId,
  platform: TrendPlatform,
): TrendFetchResult {
  return {
    provider,
    platform,
    account: {
      canonicalHandle: "acme",
      externalAccountId: null,
      displayName: "Acme",
      profileUrl: null,
      followerCount: null,
    },
    posts: [],
    providerUnitsUsed: 1,
  };
}

function fakeProvider(options: {
  id: TrendProviderId;
  platforms: readonly TrendPlatform[];
  configured?: boolean;
  fetchAccountPosts?: TrendDataProvider["fetchAccountPosts"];
  fetchTranscript?: TrendDataProvider["fetchTranscript"];
}): TrendDataProvider {
  return {
    id: options.id,
    platforms: options.platforms,
    isConfigured: () => options.configured ?? true,
    fetchAccountPosts:
      options.fetchAccountPosts ??
      vi.fn(async (input) => makeResult(options.id, input.platform)),
    ...(options.fetchTranscript
      ? { fetchTranscript: options.fetchTranscript }
      : {}),
  };
}

describe("TrendProviderRegistry", () => {
  it("routes official APIs first and falls back when primary is unconfigured", async () => {
    const ytOfficial = fakeProvider({
      id: "youtube_official",
      platforms: ["youtube"],
      configured: false,
    });
    const scrape = fakeProvider({
      id: "scrapecreators",
      platforms: ["youtube", "tiktok"],
      configured: true,
    });
    const meta = fakeProvider({
      id: "meta_ad_library",
      platforms: ["meta_ads"],
      configured: true,
    });

    const registry = new TrendProviderRegistry({
      providers: [scrape, ytOfficial, meta],
      circuitBreaker: new TrendProviderCircuitBreaker({ onOpen: vi.fn() }),
    });

    expect(registry.getConfiguredPlatforms()).toEqual([
      "tiktok",
      "youtube",
      "meta_ads",
    ]);

    const ytRes = await registry.fetchAccountPosts({
      platform: "youtube",
      handle: "@acme",
    });
    expect(ytRes.status).toBe("ok");
    if (ytRes.status === "ok") {
      expect(ytRes.result.provider).toBe("scrapecreators");
      expect(ytRes.attemptedProviders).toEqual(["scrapecreators"]);
    }

    const metaRes = await registry.fetchAccountPosts({
      platform: "meta_ads",
      handle: "acme",
    });
    expect(metaRes.status).toBe("ok");
    if (metaRes.status === "ok") {
      expect(metaRes.result.provider).toBe("meta_ad_library");
    }
  });

  it("falls back to Apify on ScrapeCreators provider failure and bypasses open circuits", async () => {
    const onOpen = vi.fn();
    const breaker = new TrendProviderCircuitBreaker({
      failureThreshold: 2,
      onOpen,
    });

    const scrapeFetch = vi.fn(async () => {
      throw new TrendProviderError({
        provider: "scrapecreators",
        platform: "tiktok",
        code: "upstream_error",
        status: 503,
        message: "service unavailable",
      });
    });
    const apifyFetch = vi.fn(async () => makeResult("apify", "tiktok"));

    const registry = new TrendProviderRegistry({
      providers: [
        fakeProvider({
          id: "scrapecreators",
          platforms: ["tiktok"],
          fetchAccountPosts: scrapeFetch,
        }),
        fakeProvider({
          id: "apify",
          platforms: ["tiktok"],
          fetchAccountPosts: apifyFetch,
        }),
      ],
      circuitBreaker: breaker,
    });

    // Calls 1 & 2: ScrapeCreators fails -> falls back to Apify; call 2 opens circuit.
    const r1 = await registry.fetchAccountPosts({
      platform: "tiktok",
      handle: "acme",
    });
    const r2 = await registry.fetchAccountPosts({
      platform: "tiktok",
      handle: "acme",
    });
    expect(r1.status).toBe("ok");
    expect(r2.status).toBe("ok");
    if (r2.status === "ok") {
      expect(r2.result.provider).toBe("apify");
      expect(r2.attemptedProviders).toEqual(["scrapecreators", "apify"]);
    }
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(breaker.isOpen("scrapecreators", "tiktok")).toBe(true);

    // Call 3: ScrapeCreators is skipped completely because its circuit is open.
    const r3 = await registry.fetchAccountPosts({
      platform: "tiktok",
      handle: "acme",
    });
    expect(scrapeFetch).toHaveBeenCalledTimes(2);
    expect(apifyFetch).toHaveBeenCalledTimes(3);
    expect(r3.status).toBe("ok");
    if (r3.status === "ok") {
      expect(r3.result.provider).toBe("apify");
      expect(r3.attemptedProviders).toEqual(["apify"]);
    }
  });

  it("does not trip circuit breaker or call fallback on account-level not_found errors", async () => {
    const breaker = new TrendProviderCircuitBreaker({
      failureThreshold: 1,
      onOpen: vi.fn(),
    });
    const apifyFetch = vi.fn(async () => makeResult("apify", "instagram"));

    const registry = new TrendProviderRegistry({
      providers: [
        fakeProvider({
          id: "scrapecreators",
          platforms: ["instagram"],
          fetchAccountPosts: vi.fn(async () => {
            throw new TrendProviderError({
              provider: "scrapecreators",
              platform: "instagram",
              code: "not_found",
              status: 404,
              message: "Account not found",
            });
          }),
        }),
        fakeProvider({
          id: "apify",
          platforms: ["instagram"],
          fetchAccountPosts: apifyFetch,
        }),
      ],
      circuitBreaker: breaker,
    });

    const outcome = await registry.fetchAccountPosts({
      platform: "instagram",
      handle: "deleted_handle",
    });

    expect(outcome).toMatchObject({
      status: "error",
      provider: "scrapecreators",
      code: "not_found",
      retryable: false,
      attemptedProviders: ["scrapecreators"],
    });
    expect(apifyFetch).not.toHaveBeenCalled();
    expect(breaker.isOpen("scrapecreators", "instagram")).toBe(false);
  });

  it("returns not_configured and circuit_open cleanly without throwing", async () => {
    const breaker = new TrendProviderCircuitBreaker({
      failureThreshold: 1,
      onOpen: vi.fn(),
    });
    const registry = new TrendProviderRegistry({
      providers: [
        fakeProvider({
          id: "scrapecreators",
          platforms: ["x"],
          configured: true,
        }),
        fakeProvider({
          id: "meta_ad_library",
          platforms: ["meta_ads"],
          configured: false,
        }),
      ],
      circuitBreaker: breaker,
    });

    const unconf = await registry.fetchAccountPosts({
      platform: "meta_ads",
      handle: "acme",
    });
    expect(unconf.status).toBe("not_configured");

    breaker.recordFailure("scrapecreators", "x");
    const openRes = await registry.fetchAccountPosts({
      platform: "x",
      handle: "acme",
    });
    expect(openRes.status).toBe("circuit_open");
    if (openRes.status === "circuit_open") {
      expect(openRes.providers).toHaveLength(1);
      expect(openRes.providers[0]?.provider).toBe("scrapecreators");
    }
  });

  it("routes fetchTranscript cleanly and respects circuit breaker state", async () => {
    const breaker = new TrendProviderCircuitBreaker({
      failureThreshold: 1,
      onOpen: vi.fn(),
    });
    const registry = new TrendProviderRegistry({
      providers: [
        fakeProvider({
          id: "scrapecreators",
          platforms: ["tiktok"],
          fetchTranscript: vi.fn(async () => ({
            provider: "scrapecreators" as const,
            transcript: "Spoken hook text",
            providerUnitsUsed: 1,
          })),
        }),
      ],
      circuitBreaker: breaker,
    });

    const ok = await registry.fetchTranscript({
      platform: "tiktok",
      postUrl: "https://www.tiktok.com/@acme/video/1",
    });
    expect(ok).toEqual({
      status: "ok",
      result: {
        provider: "scrapecreators",
        transcript: "Spoken hook text",
        providerUnitsUsed: 1,
      },
      attemptedProviders: ["scrapecreators"],
    });

    const missing = await registry.fetchTranscript({
      platform: "youtube",
      postUrl: "https://www.youtube.com/shorts/1",
    });
    expect(missing.status).toBe("not_configured");
  });

  it("trips ScrapeCreators breaker and falls back to Apify on HTTP 200 unknown maintenance envelope", async () => {
    const breaker = new TrendProviderCircuitBreaker({
      failureThreshold: 1,
      onOpen: vi.fn(),
    });
    const scrape = new ScrapeCreatorsTrendProvider({
      apiKey: "sc-key",
      fetchImpl: vi.fn(
        async () =>
          new Response(JSON.stringify({ status: "maintenance" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      ),
    });
    const apifyFetch = vi.fn(async () => makeResult("apify", "tiktok"));
    const registry = new TrendProviderRegistry({
      providers: [
        scrape,
        fakeProvider({
          id: "apify",
          platforms: ["tiktok"],
          fetchAccountPosts: apifyFetch,
        }),
      ],
      circuitBreaker: breaker,
    });

    const outcome = await registry.fetchAccountPosts({
      platform: "tiktok",
      handle: "acme",
    });
    expect(outcome.status).toBe("ok");
    if (outcome.status === "ok") {
      expect(outcome.result.provider).toBe("apify");
      expect(outcome.attemptedProviders).toEqual(["scrapecreators", "apify"]);
    }
    expect(breaker.isOpen("scrapecreators", "tiktok")).toBe(true);
  });
});
