import type { TrendPatternExtraction } from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  TrendProviderCircuitBreaker,
  TrendProviderError,
  TrendProviderRegistry,
} from "@/clients/trend-providers";

const {
  trendAccountFindMany,
  trendAccountUpdateMany,
  trendAccountUpdate,
  trendPostUpsert,
  trendPostFindMany,
  trendPostUpdate,
  trendPatternUpsert,
  projectTrendSourceCount,
  projectTrendSourceFindMany,
} = vi.hoisted(() => ({
  trendAccountFindMany: vi.fn(),
  trendAccountUpdateMany: vi.fn(),
  trendAccountUpdate: vi.fn(),
  trendPostUpsert: vi.fn(),
  trendPostFindMany: vi.fn(),
  trendPostUpdate: vi.fn(),
  trendPatternUpsert: vi.fn(),
  projectTrendSourceCount: vi.fn(),
  projectTrendSourceFindMany: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    trendAccount: {
      findMany: trendAccountFindMany,
      updateMany: trendAccountUpdateMany,
      update: trendAccountUpdate,
    },
    trendPost: {
      upsert: trendPostUpsert,
      findMany: trendPostFindMany,
      update: trendPostUpdate,
    },
    trendPattern: {
      upsert: trendPatternUpsert,
    },
    projectTrendSource: {
      count: projectTrendSourceCount,
      findMany: projectTrendSourceFindMany,
    },
  },
}));

vi.mock("@/config/env", () => ({
  getEnv: () => ({
    SCRAPECREATORS_API_KEY: "sc-live-secret-999",
    YOUTUBE_DATA_API_KEY: undefined,
    APIFY_API_TOKEN: undefined,
    META_AD_LIBRARY_ACCESS_TOKEN: undefined,
  }),
}));

import {
  MAX_CONSECUTIVE_ERRORS,
  ON_DEMAND_REFRESH_COOLDOWN_MS,
  pollDueTrendAccounts,
  refreshProjectTrendAccounts,
  UNCONFIGURED_RETRY_INTERVAL_MS,
  UNREFERENCED_POLL_INTERVAL_MS,
  WATCHED_POLL_INTERVAL_MS,
} from "./trend-ingestion.service.js";

const NOW = new Date("2026-04-15T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1_000;

function daysAgo(days: number): Date {
  return new Date(NOW.getTime() - days * DAY_MS);
}

const VALID_EXTRACTION: TrendPatternExtraction = {
  patternTitle: "Contrarian onboarding teardown",
  hookType: "contrarian_claim",
  formatArchetype: "talking_head",
  hookTemplate: "Stop doing [manual step] when [simpler workflow] works.",
  structureSteps: [
    "Open with the counterintuitive claim",
    "Show a fast 10-second proof clip",
    "Close with a concrete takeaway",
  ],
  visualMechanics: "Direct camera framing with top caption bar",
  ctaMechanism: "Ask viewers to save the checklist",
  whyItWorked: "Clear contrast hook paired with fast concrete payoff.",
  nicheTags: ["onboarding", "workflow"],
  isNonRepeatableNoise: false,
};

function makeAccount(
  overrides: Partial<{
    id: string;
    platform:
      | "TIKTOK"
      | "INSTAGRAM"
      | "X"
      | "LINKEDIN"
      | "YOUTUBE"
      | "FACEBOOK"
      | "META_ADS";
    canonicalHandle: string;
    consecutiveErrors: number;
    lastPolledAt: Date | null;
    pollLeaseUntil: Date | null;
    status: "ACTIVE" | "NOT_FOUND" | "PRIVATE" | "PAUSED";
  }> = {},
) {
  return {
    id: overrides.id ?? "acct-1",
    platform: overrides.platform ?? "TIKTOK",
    canonicalHandle: overrides.canonicalHandle ?? "acmebrand",
    externalAccountId: null,
    displayName: "Acme Brand",
    profileUrl: null,
    consecutiveErrors: overrides.consecutiveErrors ?? 0,
    lastPolledAt: overrides.lastPolledAt ?? null,
    pollLeaseUntil: overrides.pollLeaseUntil ?? null,
    status: overrides.status ?? "ACTIVE",
    nicheLinks: [{ nicheKey: "d2c_skincare_wellness" }],
  };
}

describe("trend-ingestion.service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    trendAccountUpdate.mockResolvedValue({});
    trendPostUpsert.mockResolvedValue({});
    trendPostUpdate.mockResolvedValue({});
    trendPatternUpsert.mockResolvedValue({});
    projectTrendSourceCount.mockResolvedValue(1);
  });

  it("claims leases atomically (skipping lost races) and gracefully defers unconfigured platforms", async () => {
    const unconfiguredRegistry = new TrendProviderRegistry({
      providers: [],
      circuitBreaker: new TrendProviderCircuitBreaker({ onOpen: vi.fn() }),
    });

    trendAccountFindMany.mockResolvedValue([
      makeAccount({ id: "acct-lost-race" }),
      makeAccount({ id: "acct-unconf" }),
    ]);
    trendAccountUpdateMany
      .mockResolvedValueOnce({ count: 0 }) // another worker won
      .mockResolvedValueOnce({ count: 1 }); // claimed

    const summary = await pollDueTrendAccounts({
      now: NOW,
      registry: unconfiguredRegistry,
    });

    expect(summary.claimed).toBe(1);
    expect(summary.skippedNotConfigured).toBe(1);
    expect(summary.failed).toBe(0);
    expect(trendAccountUpdate).toHaveBeenCalledWith({
      where: { id: "acct-unconf" },
      data: {
        pollLeaseUntil: null,
        nextPollAt: new Date(NOW.getTime() + UNCONFIGURED_RETRY_INTERVAL_MS),
      },
    });
  });

  it("upserts posts, computes baseline & breakout scores, lazily fetches transcript, and extracts patterns up to cap", async () => {
    const fetchAccountPosts = vi.fn(async () => ({
      provider: "scrapecreators" as const,
      platform: "tiktok" as const,
      account: {
        canonicalHandle: "acmebrand",
        externalAccountId: "ext-1",
        displayName: "Acme Brand",
        profileUrl: "https://www.tiktok.com/@acmebrand",
        followerCount: 2_500_000_000,
      },
      posts: [
        {
          externalPostId: "post-breakout",
          postUrl: "https://www.tiktok.com/@acmebrand/video/post-breakout",
          publishedAt: daysAgo(4),
          format: "short_video" as const,
          caption: "Real workflow teardown",
          thumbnailUrl: "https://cdn.example.com/thumb.jpg",
          durationSec: 42,
          views: 3_500_000_000,
          likes: 50_000,
          comments: 1_200,
          shares: 8_000,
          saves: 12_000,
          adActiveDays: null,
          adEuReach: null,
        },
      ],
      providerUnitsUsed: 1,
    }));

    const fetchTranscript = vi.fn(async () => ({
      provider: "scrapecreators" as const,
      transcript: "Spoken opening hook and payoff.",
      providerUnitsUsed: 1,
    }));

    const registry = new TrendProviderRegistry({
      providers: [
        {
          id: "scrapecreators",
          platforms: ["tiktok"],
          isConfigured: () => true,
          fetchAccountPosts,
          fetchTranscript,
        },
      ],
      circuitBreaker: new TrendProviderCircuitBreaker({ onOpen: vi.fn() }),
    });

    const extractPattern = vi.fn(async () => ({
      extraction: VALID_EXTRACTION,
      extractionModel: "google/gemini-3.8-flash",
      extractionCostUsd: 0.0005,
    }));

    trendAccountFindMany.mockResolvedValue([makeAccount()]);
    trendAccountUpdateMany.mockResolvedValue({ count: 1 });

    // 8 steady baseline posts (~10k views) + 1 huge unextracted breakout post + 1 already-extracted breakout.
    const baselineRows = Array.from({ length: 8 }, (_, idx) => ({
      id: `base-${idx}`,
      externalPostId: `ext-base-${idx}`,
      postUrl: `https://www.tiktok.com/@acmebrand/video/base-${idx}`,
      publishedAt: daysAgo(10 + idx * 3),
      format: "short_video",
      caption: "Regular post",
      thumbnailUrl: null,
      durationSec: 30,
      views: 10_000n,
      likes: 400,
      comments: 10,
      shares: 5,
      saves: 12,
      adActiveDays: null,
      adEuReach: null,
      metricsRefreshedAt: NOW,
      transcript: null,
      pattern: null,
    }));

    trendPostFindMany.mockResolvedValue([
      {
        id: "post-breakout-row",
        externalPostId: "post-breakout",
        postUrl: "https://www.tiktok.com/@acmebrand/video/post-breakout",
        publishedAt: daysAgo(4),
        format: "short_video",
        caption: "Real workflow teardown",
        thumbnailUrl: "https://cdn.example.com/thumb.jpg",
        durationSec: 42,
        views: 120_000n,
        likes: 8_000,
        comments: 300,
        shares: 900,
        saves: 2_000,
        adActiveDays: null,
        adEuReach: null,
        metricsRefreshedAt: NOW,
        transcript: null,
        pattern: null,
      },
      {
        id: "post-already-extracted",
        externalPostId: "post-done",
        postUrl: "https://www.tiktok.com/@acmebrand/video/post-done",
        publishedAt: daysAgo(5),
        format: "short_video",
        caption: "Already analyzed breakout",
        thumbnailUrl: null,
        durationSec: 35,
        views: 90_000n,
        likes: 5_000,
        comments: 100,
        shares: 400,
        saves: 800,
        adActiveDays: null,
        adEuReach: null,
        metricsRefreshedAt: NOW,
        transcript: "Existing transcript",
        pattern: { id: "pat-existing" },
      },
      ...baselineRows,
    ]);

    const summary = await pollDueTrendAccounts({
      now: NOW,
      registry,
      extractPattern,
      maxExtractionsPerRun: 5,
    });

    expect(summary).toMatchObject({
      claimed: 1,
      polled: 1,
      postsUpserted: 1,
      breakoutsDetected: 2,
      transcriptsFetched: 1,
      patternsExtracted: 1,
      extractionErrors: 0,
    });
    expect(fetchTranscript).toHaveBeenCalledTimes(1);
    expect(extractPattern).toHaveBeenCalledTimes(1);
    expect(trendPatternUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { trendPostId: "post-breakout-row" },
        create: expect.objectContaining({
          patternTitle: VALID_EXTRACTION.patternTitle,
          isNonRepeatableNoise: false,
        }),
      }),
    );

    // Verified adaptive 24h schedule when watched by >= 1 project + BigInt followerCount.
    expect(trendAccountUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "acct-1" },
        data: expect.objectContaining({
          followerCount: 2_500_000_000n,
          pollLeaseUntil: null,
          consecutiveErrors: 0,
          lastError: null,
          nextPollAt: new Date(NOW.getTime() + WATCHED_POLL_INTERVAL_MS),
        }),
      }),
    );
  });

  it("uses 72h schedule for unreferenced accounts and transitions NOT_FOUND, PRIVATE, and PAUSED with scrubbed lastError", async () => {
    // 1. Unreferenced active account -> 72h interval.
    projectTrendSourceCount.mockResolvedValue(0);
    const okRegistry = new TrendProviderRegistry({
      providers: [
        {
          id: "scrapecreators",
          platforms: ["x"],
          isConfigured: () => true,
          fetchAccountPosts: vi.fn(async () => ({
            provider: "scrapecreators" as const,
            platform: "x" as const,
            account: {
              canonicalHandle: "unwatched",
              externalAccountId: null,
              displayName: null,
              profileUrl: null,
              followerCount: null,
            },
            posts: [],
            providerUnitsUsed: 1,
          })),
        },
      ],
      circuitBreaker: new TrendProviderCircuitBreaker({ onOpen: vi.fn() }),
    });
    trendAccountFindMany.mockResolvedValue([
      makeAccount({
        id: "acct-unref",
        platform: "X",
        canonicalHandle: "unwatched",
      }),
    ]);
    trendAccountUpdateMany.mockResolvedValue({ count: 1 });
    trendPostFindMany.mockResolvedValue([]);

    await pollDueTrendAccounts({ now: NOW, registry: okRegistry });
    expect(trendAccountUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "acct-unref" },
        data: expect.objectContaining({
          nextPollAt: new Date(NOW.getTime() + UNREFERENCED_POLL_INTERVAL_MS),
        }),
      }),
    );

    // 2. Transient error reaching MAX_CONSECUTIVE_ERRORS pauses account and redacts secrets/URLs from lastError.
    vi.clearAllMocks();
    trendAccountUpdate.mockResolvedValue({});
    const failingRegistry = new TrendProviderRegistry({
      providers: [
        {
          id: "scrapecreators",
          platforms: ["tiktok"],
          isConfigured: () => true,
          fetchAccountPosts: vi.fn(async () => {
            throw new Error(
              "Upstream failed with key sc-live-secret-999 at https://api.scrapecreators.com/v1/secret",
            );
          }),
        },
      ],
      circuitBreaker: new TrendProviderCircuitBreaker({ onOpen: vi.fn() }),
    });
    trendAccountFindMany.mockResolvedValue([
      makeAccount({
        id: "acct-fail",
        consecutiveErrors: MAX_CONSECUTIVE_ERRORS - 1,
      }),
    ]);
    trendAccountUpdateMany.mockResolvedValue({ count: 1 });

    const failSummary = await pollDueTrendAccounts({
      now: NOW,
      registry: failingRegistry,
    });
    expect(failSummary.paused).toBe(1);
    const updateCall = trendAccountUpdate.mock.calls[0]?.[0];
    expect(updateCall).toMatchObject({
      where: { id: "acct-fail" },
      data: {
        status: "PAUSED",
        consecutiveErrors: MAX_CONSECUTIVE_ERRORS,
        nextPollAt: null,
        pollLeaseUntil: null,
      },
    });
    expect(String(updateCall.data.lastError)).not.toContain(
      "sc-live-secret-999",
    );
    expect(String(updateCall.data.lastError)).not.toContain(
      "api.scrapecreators.com",
    );

    // 3. NOT_FOUND and PRIVATE terminal statuses + circuit_open defer without incrementing errors.
    vi.clearAllMocks();
    trendAccountUpdate.mockResolvedValue({});
    const statusRegistry = new TrendProviderRegistry({
      providers: [
        {
          id: "scrapecreators",
          platforms: ["tiktok"],
          isConfigured: () => true,
          fetchAccountPosts: vi
            .fn()
            .mockRejectedValueOnce(
              new TrendProviderError({
                code: "not_found",
                provider: "scrapecreators",
                platform: "tiktok",
                message: "Account does not exist",
              }),
            )
            .mockRejectedValueOnce(
              new TrendProviderError({
                code: "private_account",
                provider: "scrapecreators",
                platform: "tiktok",
                message: "Account is private",
              }),
            ),
        },
      ],
      circuitBreaker: new TrendProviderCircuitBreaker({ onOpen: vi.fn() }),
    });
    trendAccountFindMany.mockResolvedValue([
      makeAccount({ id: "acct-nf", canonicalHandle: "gonehandle" }),
      makeAccount({ id: "acct-priv", canonicalHandle: "privhandle" }),
    ]);
    trendAccountUpdateMany.mockResolvedValue({ count: 1 });

    const terminalSummary = await pollDueTrendAccounts({
      now: NOW,
      registry: statusRegistry,
    });
    expect(terminalSummary).toMatchObject({
      claimed: 2,
      markedNotFound: 1,
      markedPrivate: 1,
      paused: 0,
      failed: 0,
    });
    expect(trendAccountUpdate).toHaveBeenNthCalledWith(1, {
      where: { id: "acct-nf" },
      data: {
        status: "NOT_FOUND",
        lastPolledAt: NOW,
        nextPollAt: null,
        pollLeaseUntil: null,
        lastError: "Account does not exist",
      },
    });
    expect(trendAccountUpdate).toHaveBeenNthCalledWith(2, {
      where: { id: "acct-priv" },
      data: {
        status: "PRIVATE",
        lastPolledAt: NOW,
        nextPollAt: null,
        pollLeaseUntil: null,
        lastError: "Account is private",
      },
    });

    // 4. Open circuit breaker defers cleanly without counting as an account error.
    vi.clearAllMocks();
    trendAccountUpdate.mockResolvedValue({});
    const openBreaker = new TrendProviderCircuitBreaker({
      failureThreshold: 1,
      cooldownMs: 60_000,
      now: () => NOW.getTime(),
      onOpen: vi.fn(),
    });
    openBreaker.recordFailure("scrapecreators", "tiktok");
    const circuitRegistry = new TrendProviderRegistry({
      providers: [
        {
          id: "scrapecreators",
          platforms: ["tiktok"],
          isConfigured: () => true,
          fetchAccountPosts: vi.fn(),
        },
      ],
      circuitBreaker: openBreaker,
    });
    trendAccountFindMany.mockResolvedValue([
      makeAccount({ id: "acct-cb", consecutiveErrors: 2 }),
    ]);
    trendAccountUpdateMany.mockResolvedValue({ count: 1 });

    const cbSummary = await pollDueTrendAccounts({
      now: NOW,
      registry: circuitRegistry,
    });
    expect(cbSummary).toMatchObject({
      claimed: 1,
      skippedCircuitOpen: 1,
      failed: 0,
    });
    expect(trendAccountUpdate).toHaveBeenCalledWith({
      where: { id: "acct-cb" },
      data: {
        pollLeaseUntil: null,
        nextPollAt: new Date(NOW.getTime() + 60_000),
      },
    });
  });

  it("enforces per-account cooldown and active leases in refreshProjectTrendAccounts", async () => {
    const recentPoll = new Date(
      NOW.getTime() - ON_DEMAND_REFRESH_COOLDOWN_MS + 60_000,
    );
    const activeLease = new Date(NOW.getTime() + 60_000);

    projectTrendSourceFindMany.mockResolvedValue([
      {
        trendAccount: makeAccount({
          id: "acct-cool",
          lastPolledAt: recentPoll,
        }),
      },
      {
        trendAccount: makeAccount({
          id: "acct-leased",
          pollLeaseUntil: activeLease,
        }),
      },
      { trendAccount: makeAccount({ id: "acct-paused", status: "PAUSED" }) },
      {
        trendAccount: makeAccount({
          id: "acct-ready",
          lastPolledAt: daysAgo(2),
        }),
      },
    ]);
    trendAccountUpdateMany.mockResolvedValue({ count: 1 });
    trendPostFindMany.mockResolvedValue([]);

    const registry = new TrendProviderRegistry({
      providers: [
        {
          id: "scrapecreators",
          platforms: ["tiktok"],
          isConfigured: () => true,
          fetchAccountPosts: vi.fn(async () => ({
            provider: "scrapecreators" as const,
            platform: "tiktok" as const,
            account: {
              canonicalHandle: "acmebrand",
              externalAccountId: null,
              displayName: null,
              profileUrl: null,
              followerCount: null,
            },
            posts: [],
            providerUnitsUsed: 1,
          })),
        },
      ],
      circuitBreaker: new TrendProviderCircuitBreaker({ onOpen: vi.fn() }),
    });

    const result = await refreshProjectTrendAccounts("proj-1", {
      now: NOW,
      registry,
    });

    expect(result).toMatchObject({
      claimed: 1,
      polled: 1,
      skippedCooldown: 1,
      skippedLeased: 1,
      skippedInactive: 1,
    });
  });

  it("persists isNonRepeatableNoise=true patterns so giveaway/announcement spikes are not re-extracted", async () => {
    const registry = new TrendProviderRegistry({
      providers: [
        {
          id: "scrapecreators",
          platforms: ["tiktok"],
          isConfigured: () => true,
          fetchAccountPosts: vi.fn(async () => ({
            provider: "scrapecreators" as const,
            platform: "tiktok" as const,
            account: {
              canonicalHandle: "acmebrand",
              externalAccountId: null,
              displayName: "Acme Brand",
              profileUrl: null,
              followerCount: 10_000,
            },
            posts: [],
            providerUnitsUsed: 1,
          })),
        },
      ],
      circuitBreaker: new TrendProviderCircuitBreaker({ onOpen: vi.fn() }),
    });

    const extractPattern = vi.fn(async () => ({
      extraction: {
        ...VALID_EXTRACTION,
        patternTitle: "One-off giveaway announcement",
        isNonRepeatableNoise: true,
      },
      extractionModel: "google/gemini-3.8-flash",
      extractionCostUsd: 0.0004,
    }));

    trendAccountFindMany.mockResolvedValue([makeAccount()]);
    trendAccountUpdateMany.mockResolvedValue({ count: 1 });
    trendPostFindMany.mockResolvedValue([
      {
        id: "post-noise",
        externalPostId: "ext-noise",
        postUrl: "https://www.tiktok.com/@acmebrand/video/ext-noise",
        publishedAt: daysAgo(4),
        format: "short_video",
        caption: "Big milestone: we just announced our Series B funding round",
        thumbnailUrl: null,
        durationSec: 15,
        views: 150_000n,
        likes: 9_000,
        comments: 3_000,
        shares: 2_000,
        saves: 500,
        adActiveDays: null,
        adEuReach: null,
        metricsRefreshedAt: NOW,
        transcript: "Already cached transcript",
        pattern: null,
      },
      ...Array.from({ length: 8 }, (_, idx) => ({
        id: `base-n-${idx}`,
        externalPostId: `ext-base-n-${idx}`,
        postUrl: `https://www.tiktok.com/@acmebrand/video/base-n-${idx}`,
        publishedAt: daysAgo(10 + idx * 3),
        format: "short_video",
        caption: "Steady post",
        thumbnailUrl: null,
        durationSec: 25,
        views: 10_000n,
        likes: 300,
        comments: 8,
        shares: 4,
        saves: 10,
        adActiveDays: null,
        adEuReach: null,
        metricsRefreshedAt: NOW,
        transcript: null,
        pattern: null,
      })),
    ]);

    const summary = await pollDueTrendAccounts({
      now: NOW,
      registry,
      extractPattern,
    });

    expect(summary.patternsExtracted).toBe(1);
    expect(trendPatternUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { trendPostId: "post-noise" },
        create: expect.objectContaining({
          isNonRepeatableNoise: true,
        }),
        update: {},
      }),
    );
  });
});
