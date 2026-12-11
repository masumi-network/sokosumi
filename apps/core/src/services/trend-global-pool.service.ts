import prisma from "@/lib/db/prisma";
import {
  GLOBAL_TREND_GTM_MODEL,
  GLOBAL_TREND_NICHE_KEY,
  GLOBAL_TREND_SEED_ACCOUNTS,
  type GlobalTrendSeedAccount,
} from "@/lib/trends/global-seeds";
import { toPrismaTrendPlatform } from "./trend-shared.js";

export interface EnsureGlobalTrendSeedPoolResult {
  seededAccounts: number;
  linkedSeeds: number;
  totalSeeds: number;
}

/**
 * Idempotently ensures the central curated `global_platform` format-setter pool
 * exists in `TrendAccount` and `TrendAccountNiche` (`gtmModel: "global"`,
 * `nicheKey: "global_platform"`, `isCuratedSeed: true`).
 *
 * Fast-paths with a single indexed read once all catalog entries are present,
 * so hourly `/sync/trend-radar` ticks incur near-zero overhead.
 */
export async function ensureGlobalTrendSeedPool(
  options: { now?: Date; seeds?: readonly GlobalTrendSeedAccount[] } = {},
): Promise<EnsureGlobalTrendSeedPoolResult> {
  const now = options.now ?? new Date();
  const seeds = options.seeds ?? GLOBAL_TREND_SEED_ACCOUNTS;
  if (seeds.length === 0) {
    return { seededAccounts: 0, linkedSeeds: 0, totalSeeds: 0 };
  }

  const existingLinks = await prisma.trendAccountNiche.findMany({
    where: {
      gtmModel: GLOBAL_TREND_GTM_MODEL,
      nicheKey: GLOBAL_TREND_NICHE_KEY,
      isCuratedSeed: true,
    },
    select: {
      trendAccount: {
        select: {
          platform: true,
          canonicalHandle: true,
        },
      },
    },
  });

  const existingKeys = new Set(
    existingLinks.map(
      (row) =>
        `${row.trendAccount.platform}:${row.trendAccount.canonicalHandle}`,
    ),
  );

  const missing = seeds.filter(
    (seed) =>
      !existingKeys.has(
        `${toPrismaTrendPlatform(seed.platform)}:${seed.handle}`,
      ),
  );

  if (missing.length === 0) {
    return {
      seededAccounts: 0,
      linkedSeeds: 0,
      totalSeeds: seeds.length,
    };
  }

  let seededAccounts = 0;
  let linkedSeeds = 0;

  for (const seed of missing) {
    const prismaPlatform = toPrismaTrendPlatform(seed.platform);
    const existingAccount = await prisma.trendAccount.findUnique({
      where: {
        platform_canonicalHandle: {
          platform: prismaPlatform,
          canonicalHandle: seed.handle,
        },
      },
      select: { id: true },
    });

    const accountId =
      existingAccount?.id ??
      (
        await prisma.trendAccount.upsert({
          where: {
            platform_canonicalHandle: {
              platform: prismaPlatform,
              canonicalHandle: seed.handle,
            },
          },
          create: {
            platform: prismaPlatform,
            canonicalHandle: seed.handle,
            displayName: seed.displayName,
            profileUrl: seed.profileUrl,
            nextPollAt: now,
          },
          update: {
            displayName: seed.displayName,
            profileUrl: seed.profileUrl,
          },
          select: { id: true },
        })
      ).id;

    if (!existingAccount) {
      seededAccounts += 1;
    }

    await prisma.trendAccountNiche.upsert({
      where: {
        trendAccountId_gtmModel_nicheKey: {
          trendAccountId: accountId,
          gtmModel: GLOBAL_TREND_GTM_MODEL,
          nicheKey: GLOBAL_TREND_NICHE_KEY,
        },
      },
      create: {
        trendAccountId: accountId,
        gtmModel: GLOBAL_TREND_GTM_MODEL,
        nicheKey: GLOBAL_TREND_NICHE_KEY,
        isCuratedSeed: true,
      },
      update: {
        isCuratedSeed: true,
      },
    });
    linkedSeeds += 1;
  }

  return {
    seededAccounts,
    linkedSeeds,
    totalSeeds: seeds.length,
  };
}
