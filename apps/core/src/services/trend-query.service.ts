import type { Prisma } from "@sokosumi/database";
import type {
  TrendFormatArchetype,
  TrendHookType,
  TrendPlatform,
} from "@sokosumi/soko-bot";
import prisma from "@/lib/db/prisma";
import {
  GLOBAL_TREND_GTM_MODEL,
  GLOBAL_TREND_NICHE_KEY,
} from "@/lib/trends/global-seeds";
import {
  detectRisingFormats,
  RISING_FORMAT_WINDOW_DAYS,
  type RisingFormatCluster,
  type TrendPatternObservation,
} from "@/lib/trends/scoring";
import { getBrandBrain, parseBrandBrain } from "@/services/brand-brain.service";
import {
  bigIntToSafeNumber,
  extractBrandBrainText,
  fromPrismaTrendPlatform,
  parseStructureSteps,
  selectMatchingNicheKeysForBrandText,
  toPrismaTrendPlatform,
  toTrendFormatArchetype,
  toTrendHookType,
} from "./trend-shared.js";

const DAY_MS = 24 * 60 * 60 * 1_000;
const DEFAULT_WINDOW_DAYS = 14;
const MAX_WINDOW_DAYS = 90;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const MAX_NICHE_PEER_ACCOUNTS = 200;
const MAX_GLOBAL_POOL_ACCOUNTS = 100;
const MAX_RISING_PATTERN_ROWS = 500;

export type TrendSourceScope = "watchlist" | "niche_peer" | "global_platform";
export type TrendBreakoutScopeFilter = "all" | "global" | "market";

export interface TrendPatternDto {
  id: string;
  patternTitle: string;
  hookType: TrendHookType;
  formatArchetype: TrendFormatArchetype;
  hookTemplate: string;
  structureSteps: string[];
  visualMechanics: string;
  ctaMechanism: string;
  whyItWorked: string;
  nicheTags: string[];
  isNonRepeatableNoise: boolean;
  extractionModel: string;
  createdAt: Date;
}

export interface TrendBreakoutAccountDto {
  id: string;
  platform: TrendPlatform;
  canonicalHandle: string;
  displayName: string | null;
  profileUrl: string | null;
  followerCount: number | null;
  medianPrimary: number | null;
}

export interface ProjectTrendBreakoutDto {
  id: string;
  trendAccountId: string;
  platform: TrendPlatform;
  externalPostId: string;
  postUrl: string;
  publishedAt: Date;
  format: string;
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
  primaryMetric: number | null;
  secondaryMetric: number | null;
  primaryMultiple: number | null;
  breakoutScore: number | null;
  isBreakout: boolean;
  sourceScope: TrendSourceScope;
  account: TrendBreakoutAccountDto;
  pattern: TrendPatternDto | null;
}

export interface ProjectTrendPostDetailDto extends ProjectTrendBreakoutDto {
  transcript: string | null;
  metricsRefreshedAt: Date;
}

export interface ListProjectBreakoutsFilters {
  platform?: TrendPlatform;
  hookType?: TrendHookType;
  formatArchetype?: TrendFormatArchetype;
  scope?: TrendBreakoutScopeFilter;
  includeNichePeers?: boolean;
  includeGlobal?: boolean;
  requirePattern?: boolean;
  windowDays?: number;
  limit?: number;
  now?: Date;
}

export interface ListProjectRisingFormatsFilters {
  platform?: TrendPlatform;
  scope?: TrendBreakoutScopeFilter;
  includeNichePeers?: boolean;
  includeGlobal?: boolean;
  limit?: number;
  now?: Date;
}

export interface GetProjectTrendPostDetailOptions {
  includeNichePeers?: boolean;
  includeGlobal?: boolean;
}

const TREND_PATTERN_SELECT = {
  id: true,
  createdAt: true,
  patternTitle: true,
  hookType: true,
  formatArchetype: true,
  hookTemplate: true,
  structureSteps: true,
  visualMechanics: true,
  ctaMechanism: true,
  whyItWorked: true,
  nicheTags: true,
  isNonRepeatableNoise: true,
  extractionModel: true,
} as const satisfies Prisma.TrendPatternSelect;

const TREND_POST_BREAKOUT_SELECT = {
  id: true,
  trendAccountId: true,
  platform: true,
  externalPostId: true,
  postUrl: true,
  publishedAt: true,
  format: true,
  caption: true,
  thumbnailUrl: true,
  durationSec: true,
  views: true,
  likes: true,
  comments: true,
  shares: true,
  saves: true,
  adActiveDays: true,
  adEuReach: true,
  primaryMetric: true,
  secondaryMetric: true,
  primaryMultiple: true,
  breakoutScore: true,
  isBreakout: true,
  trendAccount: {
    select: {
      id: true,
      platform: true,
      canonicalHandle: true,
      displayName: true,
      profileUrl: true,
      followerCount: true,
      medianPrimary: true,
    },
  },
  pattern: {
    select: TREND_PATTERN_SELECT,
  },
} as const satisfies Prisma.TrendPostSelect;

const TREND_POST_DETAIL_SELECT = {
  ...TREND_POST_BREAKOUT_SELECT,
  transcript: true,
  metricsRefreshedAt: true,
} as const satisfies Prisma.TrendPostSelect;

type TrendPatternRow = Prisma.TrendPatternGetPayload<{
  select: typeof TREND_PATTERN_SELECT;
}>;
type TrendPostBreakoutRow = Prisma.TrendPostGetPayload<{
  select: typeof TREND_POST_BREAKOUT_SELECT;
}>;
type TrendPostDetailRow = Prisma.TrendPostGetPayload<{
  select: typeof TREND_POST_DETAIL_SELECT;
}>;

function clampInt(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function toPatternDto(row: TrendPatternRow): TrendPatternDto {
  return {
    id: row.id,
    patternTitle: row.patternTitle,
    hookType: toTrendHookType(row.hookType),
    formatArchetype: toTrendFormatArchetype(row.formatArchetype),
    hookTemplate: row.hookTemplate,
    structureSteps: parseStructureSteps(row.structureSteps),
    visualMechanics: row.visualMechanics,
    ctaMechanism: row.ctaMechanism,
    whyItWorked: row.whyItWorked,
    nicheTags: row.nicheTags,
    isNonRepeatableNoise: row.isNonRepeatableNoise,
    extractionModel: row.extractionModel,
    createdAt: row.createdAt,
  };
}

function toBreakoutDto(
  row: TrendPostBreakoutRow,
  watchedAccountIds: ReadonlySet<string>,
  globalAccountIds: ReadonlySet<string>,
): ProjectTrendBreakoutDto {
  return {
    id: row.id,
    trendAccountId: row.trendAccountId,
    platform: fromPrismaTrendPlatform(row.platform),
    externalPostId: row.externalPostId,
    postUrl: row.postUrl,
    publishedAt: row.publishedAt,
    format: row.format,
    caption: row.caption,
    thumbnailUrl: row.thumbnailUrl,
    durationSec: row.durationSec,
    views: bigIntToSafeNumber(row.views),
    likes: row.likes,
    comments: row.comments,
    shares: row.shares,
    saves: row.saves,
    adActiveDays: row.adActiveDays,
    adEuReach: bigIntToSafeNumber(row.adEuReach),
    primaryMetric: row.primaryMetric,
    secondaryMetric: row.secondaryMetric,
    primaryMultiple: row.primaryMultiple,
    breakoutScore: row.breakoutScore,
    isBreakout: row.isBreakout,
    sourceScope: watchedAccountIds.has(row.trendAccountId)
      ? "watchlist"
      : globalAccountIds.has(row.trendAccountId)
        ? "global_platform"
        : "niche_peer",
    account: {
      id: row.trendAccount.id,
      platform: fromPrismaTrendPlatform(row.trendAccount.platform),
      canonicalHandle: row.trendAccount.canonicalHandle,
      displayName: row.trendAccount.displayName,
      profileUrl: row.trendAccount.profileUrl,
      followerCount: bigIntToSafeNumber(row.trendAccount.followerCount),
      medianPrimary: row.trendAccount.medianPrimary,
    },
    pattern: row.pattern ? toPatternDto(row.pattern) : null,
  };
}

interface AccessibleTrendAccounts {
  watchedAccountIds: Set<string>;
  globalAccountIds: Set<string>;
  allAccountIds: string[];
  accountNicheMap: Map<string, string>;
}

interface ResolveAccessibleAccountsOptions {
  scope?: TrendBreakoutScopeFilter;
  includeNichePeers?: boolean;
  includeGlobal?: boolean;
}

/**
 * Resolves the strictly tenant-scoped set of `TrendAccount` IDs visible to one
 * Project: its active `ProjectTrendSource` watchlist, optional matching niche
 * peers, and optional central `global_platform` format-setter pool.
 * Fails closed to an empty set when none match.
 */
async function resolveProjectAccessibleAccounts(
  projectId: string,
  options: ResolveAccessibleAccountsOptions,
): Promise<AccessibleTrendAccounts> {
  const scope: TrendBreakoutScopeFilter = options.scope ?? "all";
  const includeMarket = scope !== "global";
  const includeNichePeers =
    includeMarket && (options.includeNichePeers ?? true);
  const includeGlobal =
    scope === "global"
      ? true
      : scope === "market"
        ? false
        : (options.includeGlobal ?? options.includeNichePeers ?? true);

  const watchedAccountIds = new Set<string>();
  const globalAccountIds = new Set<string>();
  const allAccountSet = new Set<string>();
  const accountNicheMap = new Map<string, string>();
  const nichePairs = new Map<string, { gtmModel: string; nicheKey: string }>();

  if (includeMarket) {
    const sources = await prisma.projectTrendSource.findMany({
      where: { projectId, removedAt: null },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        trendAccountId: true,
        trendAccount: {
          select: {
            nicheLinks: {
              orderBy: [{ gtmModel: "asc" }, { nicheKey: "asc" }],
              select: { gtmModel: true, nicheKey: true },
            },
          },
        },
      },
    });

    for (const source of sources) {
      watchedAccountIds.add(source.trendAccountId);
      allAccountSet.add(source.trendAccountId);
      for (const link of source.trendAccount.nicheLinks) {
        if (
          link.gtmModel === GLOBAL_TREND_GTM_MODEL &&
          link.nicheKey === GLOBAL_TREND_NICHE_KEY
        ) {
          continue;
        }
        if (!accountNicheMap.has(source.trendAccountId)) {
          accountNicheMap.set(source.trendAccountId, link.nicheKey);
        }
        nichePairs.set(`${link.gtmModel}\0${link.nicheKey}`, link);
      }
    }

    if (includeNichePeers) {
      // Prefer the project's watched accounts' own niche tags; fall back to
      // Brand Brain text-ranked niche(s) only when no watched niche tags exist.
      if (nichePairs.size === 0) {
        const brainRow = await getBrandBrain(projectId);
        const brain = parseBrandBrain(brainRow?.body);
        if (brain?.gtmModel) {
          const matchedNicheKeys = selectMatchingNicheKeysForBrandText(
            brain.gtmModel,
            extractBrandBrainText(brain),
          );
          for (const nicheKey of matchedNicheKeys) {
            nichePairs.set(`${brain.gtmModel}\0${nicheKey}`, {
              gtmModel: brain.gtmModel,
              nicheKey,
            });
          }
        }
      }

      if (nichePairs.size > 0) {
        const peerLinks = await prisma.trendAccountNiche.findMany({
          where: {
            OR: [...nichePairs.values()].map((pair) => ({
              gtmModel: pair.gtmModel,
              nicheKey: pair.nicheKey,
            })),
            ...(watchedAccountIds.size > 0
              ? { trendAccountId: { notIn: [...watchedAccountIds] } }
              : {}),
            trendAccount: { status: "ACTIVE" },
          },
          orderBy: [
            { isCuratedSeed: "desc" },
            { trendAccountId: "asc" },
            { nicheKey: "asc" },
          ],
          select: { trendAccountId: true, nicheKey: true },
          take: MAX_NICHE_PEER_ACCOUNTS,
        });

        for (const link of peerLinks) {
          allAccountSet.add(link.trendAccountId);
          if (!accountNicheMap.has(link.trendAccountId)) {
            accountNicheMap.set(link.trendAccountId, link.nicheKey);
          }
        }
      }
    }
  }

  if (includeGlobal) {
    const globalLinks = await prisma.trendAccountNiche.findMany({
      where: {
        gtmModel: GLOBAL_TREND_GTM_MODEL,
        nicheKey: GLOBAL_TREND_NICHE_KEY,
        isCuratedSeed: true,
        ...(allAccountSet.size > 0
          ? { trendAccountId: { notIn: [...allAccountSet] } }
          : {}),
        trendAccount: { status: "ACTIVE" },
      },
      orderBy: [{ trendAccountId: "asc" }],
      select: { trendAccountId: true, nicheKey: true },
      take: MAX_GLOBAL_POOL_ACCOUNTS,
    });

    for (const link of globalLinks) {
      globalAccountIds.add(link.trendAccountId);
      allAccountSet.add(link.trendAccountId);
      if (!accountNicheMap.has(link.trendAccountId)) {
        accountNicheMap.set(link.trendAccountId, GLOBAL_TREND_NICHE_KEY);
      }
    }
  }

  return {
    watchedAccountIds,
    globalAccountIds,
    allAccountIds: [...allAccountSet],
    accountNicheMap,
  };
}

/**
 * Lists recent non-noise breakout posts scoped strictly to one Project's
 * watchlist (and optionally its matching niche peer pool), sorted by
 * `breakoutScore DESC, publishedAt DESC`.
 */
export async function listProjectBreakouts(
  projectId: string,
  filters: ListProjectBreakoutsFilters = {},
): Promise<ProjectTrendBreakoutDto[]> {
  const windowDays = clampInt(
    filters.windowDays,
    DEFAULT_WINDOW_DAYS,
    1,
    MAX_WINDOW_DAYS,
  );
  const limit = clampInt(filters.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
  const now = filters.now ?? new Date();
  const cutoff = new Date(now.getTime() - windowDays * DAY_MS);

  const { watchedAccountIds, globalAccountIds, allAccountIds } =
    await resolveProjectAccessibleAccounts(projectId, {
      scope: filters.scope,
      includeNichePeers: filters.includeNichePeers,
      includeGlobal: filters.includeGlobal,
    });
  if (allAccountIds.length === 0) return [];

  const requirePattern =
    filters.requirePattern === true ||
    filters.hookType !== undefined ||
    filters.formatArchetype !== undefined;

  const freshnessFilter: Prisma.TrendPostWhereInput =
    filters.platform === "meta_ads"
      ? { platform: "META_ADS", metricsRefreshedAt: { gte: cutoff } }
      : filters.platform
        ? {
            platform: toPrismaTrendPlatform(filters.platform),
            publishedAt: { gte: cutoff },
          }
        : {
            OR: [
              {
                platform: { not: "META_ADS" },
                publishedAt: { gte: cutoff },
              },
              {
                platform: "META_ADS",
                metricsRefreshedAt: { gte: cutoff },
              },
            ],
          };

  const patternFilter: Prisma.TrendPostWhereInput = requirePattern
    ? {
        pattern: {
          is: {
            isNonRepeatableNoise: false,
            ...(filters.hookType ? { hookType: filters.hookType } : {}),
            ...(filters.formatArchetype
              ? { formatArchetype: filters.formatArchetype }
              : {}),
          },
        },
      }
    : {
        OR: [
          { pattern: { is: null } },
          { pattern: { is: { isNonRepeatableNoise: false } } },
        ],
      };

  const where: Prisma.TrendPostWhereInput = {
    trendAccountId: { in: allAccountIds },
    isBreakout: true,
    AND: [freshnessFilter, patternFilter],
  };

  const rows = await prisma.trendPost.findMany({
    where,
    orderBy: [{ breakoutScore: "desc" }, { publishedAt: "desc" }],
    take: limit,
    select: TREND_POST_BREAKOUT_SELECT,
  });

  return rows.map((row) =>
    toBreakoutDto(row, watchedAccountIds, globalAccountIds),
  );
}

/**
 * Clusters non-noise breakout patterns across a Project's watched, niche-peer,
 * and global platform accounts over the trailing 28 days (14d vs prior 14d)
 * using `detectRisingFormats`.
 */
export async function listProjectRisingFormats(
  projectId: string,
  filters: ListProjectRisingFormatsFilters = {},
): Promise<RisingFormatCluster[]> {
  const limit = clampInt(filters.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
  const now = filters.now ?? new Date();
  const cutoff28d = new Date(
    now.getTime() - RISING_FORMAT_WINDOW_DAYS * 2 * DAY_MS,
  );

  const { allAccountIds, accountNicheMap } =
    await resolveProjectAccessibleAccounts(projectId, {
      scope: filters.scope,
      includeNichePeers: filters.includeNichePeers,
      includeGlobal: filters.includeGlobal,
    });
  if (allAccountIds.length === 0) return [];

  const freshnessFilter: Prisma.TrendPatternWhereInput =
    filters.platform === "meta_ads"
      ? {
          platform: "META_ADS",
          createdAt: { gte: cutoff28d },
          trendPost: {
            trendAccountId: { in: allAccountIds },
            isBreakout: true,
          },
        }
      : filters.platform
        ? {
            platform: toPrismaTrendPlatform(filters.platform),
            trendPost: {
              trendAccountId: { in: allAccountIds },
              isBreakout: true,
              publishedAt: { gte: cutoff28d },
            },
          }
        : {
            trendPost: {
              trendAccountId: { in: allAccountIds },
              isBreakout: true,
            },
            OR: [
              {
                platform: { not: "META_ADS" },
                trendPost: { publishedAt: { gte: cutoff28d } },
              },
              {
                platform: "META_ADS",
                createdAt: { gte: cutoff28d },
              },
            ],
          };

  const rows = await prisma.trendPattern.findMany({
    where: {
      isNonRepeatableNoise: false,
      AND: [freshnessFilter],
    },
    orderBy: [{ createdAt: "desc" }],
    take: MAX_RISING_PATTERN_ROWS,
    select: {
      createdAt: true,
      platform: true,
      formatArchetype: true,
      hookType: true,
      nicheTags: true,
      trendPost: {
        select: {
          trendAccountId: true,
          publishedAt: true,
          breakoutScore: true,
        },
      },
    },
  });

  const observations: TrendPatternObservation[] = rows.map((row) => ({
    nicheKey:
      accountNicheMap.get(row.trendPost.trendAccountId) ??
      row.nicheTags[0] ??
      "general",
    platform: fromPrismaTrendPlatform(row.platform),
    formatArchetype: toTrendFormatArchetype(row.formatArchetype),
    hookType: toTrendHookType(row.hookType),
    accountKey: row.trendPost.trendAccountId,
    observedAt:
      row.platform === "META_ADS" ? row.createdAt : row.trendPost.publishedAt,
    breakoutScore: row.trendPost.breakoutScore,
    isNonRepeatableNoise: false,
  }));

  return detectRisingFormats(observations, now).slice(0, limit);
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Reads full breakout post detail (including extracted pattern and transcript),
 * strictly enforcing that the post's `TrendAccount` is in the Project's active
 * watchlist or matching niche peer pool. Returns `null` (fail-closed) otherwise.
 */
export async function getProjectTrendPostDetail(
  projectId: string,
  trendPostId: string,
  options: GetProjectTrendPostDetailOptions = {},
): Promise<ProjectTrendPostDetailDto | null> {
  if (!UUID_RE.test(trendPostId)) return null;
  const { watchedAccountIds, globalAccountIds, allAccountIds } =
    await resolveProjectAccessibleAccounts(projectId, {
      includeNichePeers: options.includeNichePeers,
      includeGlobal: options.includeGlobal,
    });
  if (allAccountIds.length === 0) return null;

  const row: TrendPostDetailRow | null = await prisma.trendPost.findFirst({
    where: {
      id: trendPostId,
      trendAccountId: { in: allAccountIds },
    },
    select: TREND_POST_DETAIL_SELECT,
  });

  if (!row) return null;

  return {
    ...toBreakoutDto(row, watchedAccountIds, globalAccountIds),
    transcript: row.transcript,
    metricsRefreshedAt: row.metricsRefreshedAt,
  };
}
