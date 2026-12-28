import { beforeEach, describe, expect, it, vi } from "vitest";

const prismaMocks = vi.hoisted(() => ({
  trendAccountNicheFindMany: vi.fn(),
  trendAccountNicheUpsert: vi.fn(),
  trendAccountFindUnique: vi.fn(),
  trendAccountUpsert: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    trendAccountNiche: {
      findMany: prismaMocks.trendAccountNicheFindMany,
      upsert: prismaMocks.trendAccountNicheUpsert,
    },
    trendAccount: {
      findUnique: prismaMocks.trendAccountFindUnique,
      upsert: prismaMocks.trendAccountUpsert,
    },
  },
}));

import {
  GLOBAL_TREND_GTM_MODEL,
  GLOBAL_TREND_NICHE_KEY,
  type GlobalTrendSeedAccount,
} from "@/lib/trends/global-seeds";
import { ensureGlobalTrendSeedPool } from "./trend-global-pool.service.js";

const NOW = new Date("2026-12-07T12:00:00.000Z");

const SAMPLE_SEEDS: readonly GlobalTrendSeedAccount[] = [
  {
    platform: "tiktok",
    handle: "duolingo",
    displayName: "Duolingo",
    profileUrl: "https://www.tiktok.com/@duolingo",
  },
  {
    platform: "x",
    handle: "paulg",
    displayName: "Paul Graham",
    profileUrl: "https://x.com/paulg",
  },
];

describe("trend-global-pool.service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("fast-paths without writes when all global seeds are already linked", async () => {
    prismaMocks.trendAccountNicheFindMany.mockResolvedValue([
      { trendAccount: { platform: "TIKTOK", canonicalHandle: "duolingo" } },
      { trendAccount: { platform: "X", canonicalHandle: "paulg" } },
    ]);

    const result = await ensureGlobalTrendSeedPool({
      now: NOW,
      seeds: SAMPLE_SEEDS,
    });

    expect(result).toEqual({
      seededAccounts: 0,
      linkedSeeds: 0,
      totalSeeds: 2,
    });
    expect(prismaMocks.trendAccountFindUnique).not.toHaveBeenCalled();
    expect(prismaMocks.trendAccountUpsert).not.toHaveBeenCalled();
    expect(prismaMocks.trendAccountNicheUpsert).not.toHaveBeenCalled();
  });

  it("creates missing TrendAccount rows and links them to global_platform", async () => {
    prismaMocks.trendAccountNicheFindMany.mockResolvedValue([
      { trendAccount: { platform: "TIKTOK", canonicalHandle: "duolingo" } },
    ]);
    prismaMocks.trendAccountFindUnique.mockResolvedValue(null);
    prismaMocks.trendAccountUpsert.mockResolvedValue({ id: "acct-x-paulg" });
    prismaMocks.trendAccountNicheUpsert.mockResolvedValue({ id: "niche-1" });

    const result = await ensureGlobalTrendSeedPool({
      now: NOW,
      seeds: SAMPLE_SEEDS,
    });

    expect(result).toEqual({
      seededAccounts: 1,
      linkedSeeds: 1,
      totalSeeds: 2,
    });
    expect(prismaMocks.trendAccountUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          platform_canonicalHandle: {
            platform: "X",
            canonicalHandle: "paulg",
          },
        },
        create: expect.objectContaining({
          platform: "X",
          canonicalHandle: "paulg",
          displayName: "Paul Graham",
          nextPollAt: NOW,
        }),
      }),
    );
    expect(prismaMocks.trendAccountNicheUpsert).toHaveBeenCalledWith({
      where: {
        trendAccountId_gtmModel_nicheKey: {
          trendAccountId: "acct-x-paulg",
          gtmModel: GLOBAL_TREND_GTM_MODEL,
          nicheKey: GLOBAL_TREND_NICHE_KEY,
        },
      },
      create: {
        trendAccountId: "acct-x-paulg",
        gtmModel: GLOBAL_TREND_GTM_MODEL,
        nicheKey: GLOBAL_TREND_NICHE_KEY,
        isCuratedSeed: true,
      },
      update: {
        isCuratedSeed: true,
      },
    });
  });

  it("reuses existing TrendAccount rows without duplicating them", async () => {
    prismaMocks.trendAccountNicheFindMany.mockResolvedValue([]);
    prismaMocks.trendAccountFindUnique.mockResolvedValue({
      id: "acct-existing",
    });
    prismaMocks.trendAccountNicheUpsert.mockResolvedValue({ id: "niche-2" });

    const result = await ensureGlobalTrendSeedPool({
      now: NOW,
      seeds: [SAMPLE_SEEDS[0]!],
    });

    expect(result).toEqual({
      seededAccounts: 0,
      linkedSeeds: 1,
      totalSeeds: 1,
    });
    expect(prismaMocks.trendAccountUpsert).not.toHaveBeenCalled();
    expect(prismaMocks.trendAccountNicheUpsert).toHaveBeenCalledTimes(1);
  });
});
