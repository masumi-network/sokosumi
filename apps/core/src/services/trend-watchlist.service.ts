import type {
  Prisma,
  TrendAccountStatus as PrismaTrendAccountStatus,
  TrendSourceRole as PrismaTrendSourceRole,
} from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  CMO_GTM_CHANNEL_TIERS,
  type CmoGtmModel,
  MAX_PROJECT_TREND_SOURCES as SOKO_BOT_MAX_PROJECT_TREND_SOURCES,
  TREND_PLATFORMS,
  type TrendPlatform,
} from "@sokosumi/soko-bot";
import { HTTPException } from "hono/http-exception";
import {
  canonicalizeTrendHandle,
  PLATFORM_URL_HOSTS,
  sanitizeHttpUrl,
} from "@/clients/trend-providers/normalize";
import { notFound, unprocessableEntity } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { isEvalCusoProject } from "@/lib/evals/eval-guard";
import { recordCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  type DiscoveredTrendAccount,
  type DiscoverNicheTrendAccountsInput,
  discoverNicheTrendAccounts,
  extractProfileCandidateFromUrl,
} from "@/lib/trends/discover";
import { nicheSeedsForGtmModel } from "@/lib/trends/niche-seeds";
import { getBrandBrain, parseBrandBrain } from "@/services/brand-brain.service";
import { listCusosWithApprovedStrategy } from "@/services/cmo-cuso.service";
import {
  bigIntToSafeNumber,
  extractBrandBrainText,
  fromPrismaTrendPlatform,
  isTrendPlatformKey,
  rankNicheKeysForBrandText,
  toPrismaTrendPlatform,
} from "./trend-shared.js";

/** Maximum watched trend accounts allowed per Project (approved product cap). */
export const MAX_PROJECT_TREND_SOURCES = SOKO_BOT_MAX_PROJECT_TREND_SOURCES;

/** Default active target for automatic discovery, leaving room for manual picks. */
export const AUTO_DISCOVERY_TARGET_SOURCES = 10;

/** Maximum unseeded CMO projects backfilled per background trend-radar sync tick. */
export const MAX_BACKFILL_PROJECTS_PER_TICK = 3;

export type TrendSourceAddedBy = "member" | "auto" | "research" | "cuso";

/** Typed 409 error raised when adding another source would exceed the per-project cap. */
export class TrendWatchlistCapError extends HTTPException {
  readonly kind = "trend_source_limit_reached" as const;
  readonly limit = MAX_PROJECT_TREND_SOURCES;

  constructor(projectId: string) {
    super(409, {
      message: `A project can watch at most ${MAX_PROJECT_TREND_SOURCES} trend accounts. Remove one before adding another.`,
      cause: {
        kind: "trend_source_limit_reached",
        extensions: { projectId, limit: MAX_PROJECT_TREND_SOURCES },
      },
    });
    this.name = "TrendWatchlistCapError";
  }
}

export interface ProjectTrendAccountDto {
  id: string;
  platform: TrendPlatform;
  canonicalHandle: string;
  externalAccountId: string | null;
  displayName: string | null;
  profileUrl: string | null;
  followerCount: number | null;
  status: PrismaTrendAccountStatus;
  baselinePostCount: number;
  medianPrimary: number | null;
  medianSecondary: number | null;
  baselineUpdatedAt: Date | null;
  lastPolledAt: Date | null;
  nextPollAt: Date | null;
  consecutiveErrors: number;
  nicheKeys: string[];
}

export interface ProjectTrendSourceDto {
  id: string;
  projectId: string;
  trendAccountId: string;
  trackedCompetitorId: string | null;
  role: PrismaTrendSourceRole;
  addedBy: string;
  createdAt: Date;
  updatedAt: Date;
  account: ProjectTrendAccountDto;
}

export interface AddProjectTrendSourceInput {
  projectId: string;
  platform: TrendPlatform;
  handle: string;
  role?: PrismaTrendSourceRole;
  addedBy?: TrendSourceAddedBy;
  trackedCompetitorId?: string | null;
  displayName?: string | null;
  profileUrl?: string | null;
  gtmModel?: CmoGtmModel | null;
  nicheKey?: string | null;
  isCuratedSeed?: boolean;
}

export interface SeedProjectTrendWatchlistOptions {
  gtmModel?: CmoGtmModel | null;
  now?: Date;
  /** Skip seeding when this Project already has any watchlist row (active or removed). */
  onlyIfNeverSeeded?: boolean;
  /** Run Exa + model niche creator discovery when active sources are below target. Defaults to `true`. */
  discover?: boolean;
  /** Target active source count for automatic discovery (capped at `MAX_PROJECT_TREND_SOURCES`). */
  targetActiveCount?: number;
  /** Injectable discovery helper for tests. */
  discoverAccounts?: (
    input: DiscoverNicheTrendAccountsInput,
  ) => Promise<DiscoveredTrendAccount[]>;
}

export interface SeedUnseededCmoWatchlistsResult {
  checked: number;
  seededProjects: number;
  accountsAdded: number;
}

export interface SeedProjectTrendWatchlistResult {
  added: number;
  skippedAlreadyTracked: number;
  skippedRemoved: number;
  skippedCap: number;
  totalActive: number;
  matchedNicheKeys: string[];
}

export interface SyncCompetitorTrendSourcesResult {
  added: number;
  removed: number;
  skippedMemberOwned: number;
  skippedRemoved: number;
  skippedCap: number;
}

const PROJECT_TREND_SOURCE_SELECT = {
  id: true,
  projectId: true,
  trendAccountId: true,
  trackedCompetitorId: true,
  role: true,
  addedBy: true,
  createdAt: true,
  updatedAt: true,
  trendAccount: {
    select: {
      id: true,
      platform: true,
      canonicalHandle: true,
      externalAccountId: true,
      displayName: true,
      profileUrl: true,
      followerCount: true,
      status: true,
      baselinePostCount: true,
      medianPrimary: true,
      medianSecondary: true,
      baselineUpdatedAt: true,
      lastPolledAt: true,
      nextPollAt: true,
      consecutiveErrors: true,
      nicheLinks: {
        select: { nicheKey: true },
      },
    },
  },
} as const satisfies Prisma.ProjectTrendSourceSelect;

type ProjectTrendSourceRow = Prisma.ProjectTrendSourceGetPayload<{
  select: typeof PROJECT_TREND_SOURCE_SELECT;
}>;

const COMPETITOR_HANDLES_SELECT = {
  id: true,
  name: true,
  removedAt: true,
  instagramHandle: true,
  facebookHandle: true,
  tiktokHandle: true,
  xHandle: true,
  linkedinHandle: true,
  youtubeHandle: true,
} as const satisfies Prisma.TrackedCompetitorSelect;

type CompetitorHandlesRow = Prisma.TrackedCompetitorGetPayload<{
  select: typeof COMPETITOR_HANDLES_SELECT;
}>;

function toProjectTrendSourceDto(
  row: ProjectTrendSourceRow,
): ProjectTrendSourceDto {
  return {
    id: row.id,
    projectId: row.projectId,
    trendAccountId: row.trendAccountId,
    trackedCompetitorId: row.trackedCompetitorId,
    role: row.role,
    addedBy: row.addedBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    account: {
      id: row.trendAccount.id,
      platform: fromPrismaTrendPlatform(row.trendAccount.platform),
      canonicalHandle: row.trendAccount.canonicalHandle,
      externalAccountId: row.trendAccount.externalAccountId,
      displayName: row.trendAccount.displayName,
      profileUrl: row.trendAccount.profileUrl,
      followerCount: bigIntToSafeNumber(row.trendAccount.followerCount),
      status: row.trendAccount.status,
      baselinePostCount: row.trendAccount.baselinePostCount,
      medianPrimary: row.trendAccount.medianPrimary,
      medianSecondary: row.trendAccount.medianSecondary,
      baselineUpdatedAt: row.trendAccount.baselineUpdatedAt,
      lastPolledAt: row.trendAccount.lastPolledAt,
      nextPollAt: row.trendAccount.nextPollAt,
      consecutiveErrors: row.trendAccount.consecutiveErrors,
      nicheKeys: row.trendAccount.nicheLinks.map((link) => link.nicheKey),
    },
  };
}

async function lockProjectWatchlist(
  tx: Prisma.TransactionClient,
  projectId: string,
): Promise<void> {
  await tx.$executeRaw`SELECT 1 FROM ${sharedTable("project")} WHERE id = ${projectId}::uuid FOR NO KEY UPDATE`;
}

function normalizeOptionalLabel(
  value: string | null | undefined,
): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 160) : null;
}

function normalizeOptionalNicheKey(
  value: string | null | undefined,
): string | null {
  if (!value) return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed.slice(0, 80) : null;
}

/**
 * Computes ordered platform priority for a GTM model using `CMO_GTM_CHANNEL_TIERS`:
 * primary channels first, supporting channels second, syndicated channels third.
 */
export function trendPlatformOrderForGtmModel(
  gtmModel: CmoGtmModel | null | undefined,
): TrendPlatform[] {
  if (!gtmModel) {
    return [...TREND_PLATFORMS];
  }
  const tierMap = CMO_GTM_CHANNEL_TIERS[gtmModel];
  const ordered: TrendPlatform[] = [];
  const seen = new Set<TrendPlatform>();

  for (const group of [
    tierMap.primary,
    tierMap.supporting,
    tierMap.syndicated,
  ]) {
    for (const channel of group) {
      if (isTrendPlatformKey(channel) && !seen.has(channel)) {
        seen.add(channel);
        ordered.push(channel);
      }
    }
  }
  for (const platform of TREND_PLATFORMS) {
    if (!seen.has(platform)) {
      ordered.push(platform);
    }
  }
  return ordered;
}

function platformPriorityRank(
  platform: TrendPlatform,
  orderedPlatforms: readonly TrendPlatform[],
): number {
  const index = orderedPlatforms.indexOf(platform);
  return index === -1 ? orderedPlatforms.length : index;
}

function shouldSeedMetaAdsForGtmModel(
  gtmModel: CmoGtmModel | null | undefined,
): boolean {
  if (!gtmModel) return false;
  const tierMap = CMO_GTM_CHANNEL_TIERS[gtmModel];
  return (
    tierMap.primary.includes("meta_ads") ||
    tierMap.supporting.includes("meta_ads")
  );
}

interface CompetitorHandleCandidate {
  platform: TrendPlatform;
  canonicalHandle: string;
  displayName: string;
  trackedCompetitorId: string;
}

function extractCompetitorHandleCandidates(
  competitor: CompetitorHandlesRow,
  gtmModel: CmoGtmModel | null | undefined,
  orderedPlatforms: readonly TrendPlatform[],
): CompetitorHandleCandidate[] {
  const pairs: Array<[TrendPlatform, string | null]> = [
    ["instagram", competitor.instagramHandle],
    ["facebook", competitor.facebookHandle],
    ["tiktok", competitor.tiktokHandle],
    ["x", competitor.xHandle],
    ["linkedin", competitor.linkedinHandle],
    ["youtube", competitor.youtubeHandle],
  ];

  if (competitor.facebookHandle && shouldSeedMetaAdsForGtmModel(gtmModel)) {
    pairs.push(["meta_ads", competitor.facebookHandle]);
  }

  const candidates: CompetitorHandleCandidate[] = [];
  const seen = new Set<string>();
  for (const [platform, rawHandle] of pairs) {
    if (!rawHandle) continue;
    const canonicalHandle = canonicalizeTrendHandle(platform, rawHandle);
    if (!canonicalHandle) continue;
    const dedupKey = `${platform}:${canonicalHandle}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    candidates.push({
      platform,
      canonicalHandle,
      displayName: competitor.name,
      trackedCompetitorId: competitor.id,
    });
  }

  candidates.sort(
    (a, b) =>
      platformPriorityRank(a.platform, orderedPlatforms) -
      platformPriorityRank(b.platform, orderedPlatforms),
  );
  return candidates;
}

async function upsertGlobalTrendAccount(
  tx: Prisma.TransactionClient,
  input: {
    platform: TrendPlatform;
    canonicalHandle: string;
    displayName: string | null;
    profileUrl: string | null;
    reactivateIfInactive: boolean;
    now: Date;
  },
): Promise<{ id: string }> {
  const prismaPlatform = toPrismaTrendPlatform(input.platform);
  const existing = await tx.trendAccount.findUnique({
    where: {
      platform_canonicalHandle: {
        platform: prismaPlatform,
        canonicalHandle: input.canonicalHandle,
      },
    },
    select: {
      id: true,
      status: true,
      displayName: true,
      profileUrl: true,
    },
  });

  if (!existing) {
    return tx.trendAccount.upsert({
      where: {
        platform_canonicalHandle: {
          platform: prismaPlatform,
          canonicalHandle: input.canonicalHandle,
        },
      },
      create: {
        platform: prismaPlatform,
        canonicalHandle: input.canonicalHandle,
        displayName: input.displayName,
        profileUrl: input.profileUrl,
        status: "ACTIVE",
        nextPollAt: input.now,
      },
      update: {},
      select: { id: true },
    });
  }

  const shouldReactivate =
    input.reactivateIfInactive &&
    (existing.status === "NOT_FOUND" || existing.status === "PAUSED");
  const shouldBackfillDisplayName =
    existing.displayName === null && input.displayName !== null;
  const shouldBackfillProfileUrl =
    existing.profileUrl === null && input.profileUrl !== null;

  if (
    shouldReactivate ||
    shouldBackfillDisplayName ||
    shouldBackfillProfileUrl
  ) {
    return tx.trendAccount.update({
      where: { id: existing.id },
      data: {
        ...(shouldReactivate
          ? {
              status: "ACTIVE",
              consecutiveErrors: 0,
              lastError: null,
              nextPollAt: input.now,
            }
          : {}),
        ...(shouldBackfillDisplayName
          ? { displayName: input.displayName }
          : {}),
        ...(shouldBackfillProfileUrl ? { profileUrl: input.profileUrl } : {}),
      },
      select: { id: true },
    });
  }

  return { id: existing.id };
}

/**
 * Lists all active trend sources watched by one Project, joined with global
 * Tier-1 `TrendAccount` state and JSON-safe numeric metrics.
 */
export async function listProjectTrendSources(
  projectId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<ProjectTrendSourceDto[]> {
  const rows = await db.projectTrendSource.findMany({
    where: { projectId, removedAt: null },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: PROJECT_TREND_SOURCE_SELECT,
  });
  return rows.map(toProjectTrendSourceDto);
}

/**
 * Validates and canonicalizes a handle, upserts the global Tier-1 `TrendAccount`,
 * and attaches it to the Project's watchlist within `MAX_PROJECT_TREND_SOURCES` (15).
 * Idempotent when the Project already actively watches that account.
 */
export async function addProjectTrendSource(
  input: AddProjectTrendSourceInput,
  options: { now?: Date } = {},
): Promise<ProjectTrendSourceDto> {
  const canonicalHandle = canonicalizeTrendHandle(input.platform, input.handle);
  if (!canonicalHandle) {
    throw unprocessableEntity(
      `Invalid ${input.platform} handle. Pass a plain handle or a valid ${input.platform} profile URL.`,
    );
  }

  const safeProfileUrl = input.profileUrl
    ? sanitizeHttpUrl(input.profileUrl, {
        allowedHosts: PLATFORM_URL_HOSTS[input.platform],
      })
    : null;
  if (input.profileUrl && !safeProfileUrl) {
    throw unprocessableEntity(`Invalid ${input.platform} profile URL.`);
  }

  const now = options.now ?? new Date();
  const addedBy: TrendSourceAddedBy = input.addedBy ?? "member";
  const role: PrismaTrendSourceRole = input.role ?? "CATEGORY_CREATOR";
  const displayName = normalizeOptionalLabel(input.displayName);
  const nicheKey = normalizeOptionalNicheKey(input.nicheKey);
  const trackedCompetitorId = input.trackedCompetitorId ?? null;
  const resolvedGtmModel: CmoGtmModel | null =
    input.gtmModel ??
    (nicheKey
      ? (parseBrandBrain((await getBrandBrain(input.projectId))?.body)
          ?.gtmModel ?? null)
      : null);

  const row = await prisma.$transaction(async (tx) => {
    await lockProjectWatchlist(tx, input.projectId);

    if (trackedCompetitorId) {
      const competitor = await tx.trackedCompetitor.findFirst({
        where: {
          id: trackedCompetitorId,
          projectId: input.projectId,
          removedAt: null,
        },
        select: { id: true },
      });
      if (!competitor) {
        throw notFound("Tracked competitor not found in this project");
      }
    }

    const account = await upsertGlobalTrendAccount(tx, {
      platform: input.platform,
      canonicalHandle,
      displayName,
      profileUrl: safeProfileUrl,
      reactivateIfInactive: addedBy === "member" || addedBy === "cuso",
      now,
    });

    if (resolvedGtmModel && nicheKey) {
      await tx.trendAccountNiche.upsert({
        where: {
          trendAccountId_gtmModel_nicheKey: {
            trendAccountId: account.id,
            gtmModel: resolvedGtmModel,
            nicheKey,
          },
        },
        create: {
          trendAccountId: account.id,
          gtmModel: resolvedGtmModel,
          nicheKey,
          isCuratedSeed: input.isCuratedSeed === true,
        },
        update: {},
      });
    }

    const existingSource = await tx.projectTrendSource.findUnique({
      where: {
        projectId_trendAccountId: {
          projectId: input.projectId,
          trendAccountId: account.id,
        },
      },
      select: {
        ...PROJECT_TREND_SOURCE_SELECT,
        removedAt: true,
      },
    });

    if (existingSource && existingSource.removedAt === null) {
      if (
        (addedBy === "member" && existingSource.addedBy !== "member") ||
        (addedBy === "cuso" &&
          existingSource.addedBy !== "member" &&
          existingSource.addedBy !== "cuso")
      ) {
        return tx.projectTrendSource.update({
          where: { id: existingSource.id },
          data: {
            addedBy,
            ...(input.role ? { role: input.role } : {}),
            ...(trackedCompetitorId ? { trackedCompetitorId } : {}),
          },
          select: PROJECT_TREND_SOURCE_SELECT,
        });
      }
      return existingSource;
    }

    const activeCount = await tx.projectTrendSource.count({
      where: { projectId: input.projectId, removedAt: null },
    });
    if (activeCount >= MAX_PROJECT_TREND_SOURCES) {
      throw new TrendWatchlistCapError(input.projectId);
    }

    if (existingSource) {
      return tx.projectTrendSource.update({
        where: { id: existingSource.id },
        data: {
          removedAt: null,
          role,
          addedBy,
          trackedCompetitorId,
        },
        select: PROJECT_TREND_SOURCE_SELECT,
      });
    }

    return tx.projectTrendSource.create({
      data: {
        projectId: input.projectId,
        trendAccountId: account.id,
        trackedCompetitorId,
        role,
        addedBy,
      },
      select: PROJECT_TREND_SOURCE_SELECT,
    });
  });

  return toProjectTrendSourceDto(row);
}

/**
 * Strictly `projectId`-scoped removal of a `ProjectTrendSource` row ONLY.
 * Marks `removedAt` so future auto-seeding respects the member's removal and
 * NEVER deletes or mutates the global Tier-1 `TrendAccount`.
 */
export async function removeProjectTrendSource(
  projectId: string,
  sourceId: string,
  options: { now?: Date } = {},
): Promise<{ id: string; trendAccountId: string }> {
  const now = options.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    await lockProjectWatchlist(tx, projectId);
    const existing = await tx.projectTrendSource.findFirst({
      where: { id: sourceId, projectId, removedAt: null },
      select: { id: true, trendAccountId: true },
    });
    if (!existing) {
      throw notFound("Trend source not found");
    }
    await tx.projectTrendSource.update({
      where: { id: existing.id },
      data: { removedAt: now },
    });
    return existing;
  });
}

/**
 * Auto-seeds a Project's trend watchlist from its Brand Brain (`gtmModel` +
 * category/summary), active `TrackedCompetitor` multi-platform handles, and
 * matching curated seed accounts from `TREND_NICHE_SEED_CATALOG`.
 *
 * Strictly enforces `MAX_PROJECT_TREND_SOURCES = 15`, prioritizes primary and
 * supporting channels for the Project's `gtmModel`, never deletes or overwrites
 * `addedBy === "member"` sources, and never resurrects removed sources.
 */
export async function seedProjectTrendWatchlist(
  projectId: string,
  options: SeedProjectTrendWatchlistOptions = {},
): Promise<SeedProjectTrendWatchlistResult> {
  const now = options.now ?? new Date();
  const brandBrainRow = await getBrandBrain(projectId);
  const parsedBrain = parseBrandBrain(brandBrainRow?.body);
  const gtmModel: CmoGtmModel | null =
    options.gtmModel ?? parsedBrain?.gtmModel ?? null;

  const brandText = extractBrandBrainText(parsedBrain);

  const orderedPlatforms = trendPlatformOrderForGtmModel(gtmModel);
  const matchedNicheKeys = gtmModel
    ? rankNicheKeysForBrandText(gtmModel, brandText)
    : [];
  const primaryNicheKey = matchedNicheKeys[0] ?? null;

  // Look up global curated seed accounts matching the project's GTM + niches
  // with deterministic ordering so priority sorting never sees arbitrary slices.
  const curatedNicheLinks =
    gtmModel && matchedNicheKeys.length > 0
      ? await prisma.trendAccountNiche.findMany({
          where: {
            gtmModel,
            nicheKey: { in: matchedNicheKeys },
            isCuratedSeed: true,
            trendAccount: { status: "ACTIVE" },
          },
          orderBy: [{ nicheKey: "asc" }, { trendAccountId: "asc" }],
          select: {
            trendAccountId: true,
            nicheKey: true,
            trendAccount: {
              select: { id: true, platform: true },
            },
          },
        })
      : [];

  const nicheRank = new Map(
    matchedNicheKeys.map((key, idx) => [key, idx] as const),
  );
  const sortedSeedAccountIds: string[] = [];
  const seenSeedIds = new Set<string>();
  const sortedLinks = [...curatedNicheLinks].sort((a, b) => {
    const platDiff =
      platformPriorityRank(
        fromPrismaTrendPlatform(a.trendAccount.platform),
        orderedPlatforms,
      ) -
      platformPriorityRank(
        fromPrismaTrendPlatform(b.trendAccount.platform),
        orderedPlatforms,
      );
    if (platDiff !== 0) return platDiff;
    const nicheDiff =
      (nicheRank.get(a.nicheKey) ?? 999) - (nicheRank.get(b.nicheKey) ?? 999);
    if (nicheDiff !== 0) return nicheDiff;
    return a.trendAccountId.localeCompare(b.trendAccountId);
  });
  for (const link of sortedLinks) {
    if (seenSeedIds.has(link.trendAccountId)) continue;
    seenSeedIds.add(link.trendAccountId);
    sortedSeedAccountIds.push(link.trendAccountId);
  }

  const discoveryTarget = Math.min(
    MAX_PROJECT_TREND_SOURCES,
    Math.max(
      1,
      Math.trunc(options.targetActiveCount ?? AUTO_DISCOVERY_TARGET_SOURCES),
    ),
  );

  const phase1 = await prisma.$transaction(async (tx) => {
    await lockProjectWatchlist(tx, projectId);

    const existingSources = await tx.projectTrendSource.findMany({
      where: { projectId },
      select: {
        id: true,
        trendAccountId: true,
        addedBy: true,
        removedAt: true,
        trendAccount: {
          select: { platform: true, canonicalHandle: true },
        },
      },
    });

    const activeAccountIds = new Set<string>();
    const removedAccountIds = new Set<string>();
    const activeHandleKeys = new Set<string>();
    const removedHandleKeys = new Set<string>();
    for (const source of existingSources) {
      const handleKey = `${fromPrismaTrendPlatform(source.trendAccount.platform)}:${source.trendAccount.canonicalHandle}`;
      if (source.removedAt === null) {
        activeAccountIds.add(source.trendAccountId);
        activeHandleKeys.add(handleKey);
      } else {
        removedAccountIds.add(source.trendAccountId);
        removedHandleKeys.add(handleKey);
      }
    }

    if (options.onlyIfNeverSeeded && existingSources.length > 0) {
      return {
        skippedAlreadySeeded: true,
        added: 0,
        skippedAlreadyTracked: 0,
        skippedRemoved: 0,
        skippedCap: 0,
        totalActive: activeAccountIds.size,
        allKnownHandleKeys: new Set([
          ...activeHandleKeys,
          ...removedHandleKeys,
        ]),
      };
    }

    const competitors = await tx.trackedCompetitor.findMany({
      where: { projectId, removedAt: null },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: COMPETITOR_HANDLES_SELECT,
    });

    const competitorCandidates: CompetitorHandleCandidate[] = [];
    const seenCompKeys = new Set<string>();
    for (const competitor of competitors) {
      for (const candidate of extractCompetitorHandleCandidates(
        competitor,
        gtmModel,
        orderedPlatforms,
      )) {
        const key = `${candidate.platform}:${candidate.canonicalHandle}`;
        if (seenCompKeys.has(key)) continue;
        seenCompKeys.add(key);
        competitorCandidates.push(candidate);
      }
    }
    competitorCandidates.sort(
      (a, b) =>
        platformPriorityRank(a.platform, orderedPlatforms) -
        platformPriorityRank(b.platform, orderedPlatforms),
    );

    let activeCount = activeAccountIds.size;
    let added = 0;
    let skippedAlreadyTracked = 0;
    let skippedRemoved = 0;
    let skippedCap = 0;

    // 1. Seed competitor handles first (primary -> supporting -> syndicated).
    for (const candidate of competitorCandidates) {
      const handleKey = `${candidate.platform}:${candidate.canonicalHandle}`;
      if (activeHandleKeys.has(handleKey)) {
        skippedAlreadyTracked += 1;
        continue;
      }
      if (removedHandleKeys.has(handleKey)) {
        skippedRemoved += 1;
        continue;
      }
      if (activeCount >= MAX_PROJECT_TREND_SOURCES) {
        skippedCap += 1;
        continue;
      }

      const account = await upsertGlobalTrendAccount(tx, {
        platform: candidate.platform,
        canonicalHandle: candidate.canonicalHandle,
        displayName: candidate.displayName,
        profileUrl: null,
        reactivateIfInactive: false,
        now,
      });

      if (gtmModel && primaryNicheKey) {
        await tx.trendAccountNiche.upsert({
          where: {
            trendAccountId_gtmModel_nicheKey: {
              trendAccountId: account.id,
              gtmModel,
              nicheKey: primaryNicheKey,
            },
          },
          create: {
            trendAccountId: account.id,
            gtmModel,
            nicheKey: primaryNicheKey,
            isCuratedSeed: false,
          },
          update: {},
        });
      }

      if (activeAccountIds.has(account.id)) {
        skippedAlreadyTracked += 1;
        continue;
      }
      if (removedAccountIds.has(account.id)) {
        skippedRemoved += 1;
        continue;
      }

      await tx.projectTrendSource.create({
        data: {
          projectId,
          trendAccountId: account.id,
          trackedCompetitorId: candidate.trackedCompetitorId,
          role: "COMPETITOR",
          addedBy: "auto",
        },
      });
      activeAccountIds.add(account.id);
      activeHandleKeys.add(handleKey);
      activeCount += 1;
      added += 1;
    }

    // 2. Fill remaining room with matching curated niche seeds.
    for (const seedAccountId of sortedSeedAccountIds) {
      if (activeAccountIds.has(seedAccountId)) {
        skippedAlreadyTracked += 1;
        continue;
      }
      if (removedAccountIds.has(seedAccountId)) {
        skippedRemoved += 1;
        continue;
      }
      if (activeCount >= MAX_PROJECT_TREND_SOURCES) {
        skippedCap += 1;
        continue;
      }

      await tx.projectTrendSource.create({
        data: {
          projectId,
          trendAccountId: seedAccountId,
          trackedCompetitorId: null,
          role: "NICHE_SEED",
          addedBy: "auto",
        },
      });
      activeAccountIds.add(seedAccountId);
      activeCount += 1;
      added += 1;
    }

    return {
      skippedAlreadySeeded: false,
      added,
      skippedAlreadyTracked,
      skippedRemoved,
      skippedCap,
      totalActive: activeCount,
      allKnownHandleKeys: new Set([...activeHandleKeys, ...removedHandleKeys]),
    };
  });

  if (
    phase1.skippedAlreadySeeded ||
    options.discover === false ||
    phase1.totalActive >= discoveryTarget
  ) {
    return {
      added: phase1.added,
      skippedAlreadyTracked: phase1.skippedAlreadyTracked,
      skippedRemoved: phase1.skippedRemoved,
      skippedCap: phase1.skippedCap,
      totalActive: phase1.totalActive,
      matchedNicheKeys,
    };
  }

  // 3. Discover public category creators outside any DB lock when the watchlist
  //    still has room below `discoveryTarget`.
  const projectContext = await loadDiscoveryProjectContext(
    projectId,
    parsedBrain?.channels,
  );
  const skipHandleKeys = new Set([
    ...phase1.allKnownHandleKeys,
    ...projectContext.ownHandleKeys,
  ]);
  const nicheLabels = gtmModel
    ? matchedNicheKeys
        .map(
          (key) =>
            nicheSeedsForGtmModel(gtmModel).find(
              (seed) => seed.nicheKey === key,
            )?.label,
        )
        .filter((label): label is string => Boolean(label))
    : [];

  const discoverAccounts =
    options.discoverAccounts ?? discoverNicheTrendAccounts;
  let discovered: DiscoveredTrendAccount[] = [];
  try {
    discovered = await discoverAccounts({
      projectId,
      businessName: projectContext.businessName,
      websiteUrl: projectContext.websiteUrl,
      brandText,
      gtmModel,
      platforms: orderedPlatforms,
      nicheLabels,
      skipHandleKeys,
      maxAccounts: discoveryTarget - phase1.totalActive,
    });
  } catch (error) {
    recordCoreWarning(
      {
        operation: "trend_watchlist_discover",
        project: { id: projectId },
      },
      {
        message: "Could not discover niche Trend Radar accounts",
        why: "Exa or model account discovery threw during watchlist seeding",
        fix: "Any competitor or curated accounts were kept; discovery can be retried from Trends.",
      },
      { failure: messageSafeErrorFields(error) },
    );
    discovered = [];
  }

  if (discovered.length === 0) {
    return {
      added: phase1.added,
      skippedAlreadyTracked: phase1.skippedAlreadyTracked,
      skippedRemoved: phase1.skippedRemoved,
      skippedCap: phase1.skippedCap,
      totalActive: phase1.totalActive,
      matchedNicheKeys,
    };
  }

  // 4. Re-lock and insert discovered accounts safely against concurrent edits.
  const phase2 = await prisma.$transaction(async (tx) => {
    await lockProjectWatchlist(tx, projectId);

    const existingSources = await tx.projectTrendSource.findMany({
      where: { projectId },
      select: {
        trendAccountId: true,
        removedAt: true,
        trendAccount: {
          select: { platform: true, canonicalHandle: true },
        },
      },
    });

    const activeAccountIds = new Set<string>();
    const removedAccountIds = new Set<string>();
    const activeHandleKeys = new Set<string>();
    const removedHandleKeys = new Set<string>();
    for (const source of existingSources) {
      const handleKey = `${fromPrismaTrendPlatform(source.trendAccount.platform)}:${source.trendAccount.canonicalHandle}`;
      if (source.removedAt === null) {
        activeAccountIds.add(source.trendAccountId);
        activeHandleKeys.add(handleKey);
      } else {
        removedAccountIds.add(source.trendAccountId);
        removedHandleKeys.add(handleKey);
      }
    }

    let activeCount = activeAccountIds.size;
    let added = 0;
    let skippedAlreadyTracked = 0;
    let skippedRemoved = 0;
    let skippedCap = 0;

    for (const candidate of discovered) {
      const handleKey = `${candidate.platform}:${candidate.canonicalHandle}`;
      if (activeHandleKeys.has(handleKey)) {
        skippedAlreadyTracked += 1;
        continue;
      }
      if (removedHandleKeys.has(handleKey)) {
        skippedRemoved += 1;
        continue;
      }
      if (activeCount >= discoveryTarget) {
        skippedCap += 1;
        continue;
      }

      const account = await upsertGlobalTrendAccount(tx, {
        platform: candidate.platform,
        canonicalHandle: candidate.canonicalHandle,
        displayName: candidate.displayName,
        profileUrl: candidate.profileUrl,
        reactivateIfInactive: false,
        now,
      });

      if (gtmModel && primaryNicheKey) {
        await tx.trendAccountNiche.upsert({
          where: {
            trendAccountId_gtmModel_nicheKey: {
              trendAccountId: account.id,
              gtmModel,
              nicheKey: primaryNicheKey,
            },
          },
          create: {
            trendAccountId: account.id,
            gtmModel,
            nicheKey: primaryNicheKey,
            isCuratedSeed: false,
          },
          update: {},
        });
      }

      if (activeAccountIds.has(account.id)) {
        skippedAlreadyTracked += 1;
        continue;
      }
      if (removedAccountIds.has(account.id)) {
        skippedRemoved += 1;
        continue;
      }

      await tx.projectTrendSource.create({
        data: {
          projectId,
          trendAccountId: account.id,
          trackedCompetitorId: null,
          role: candidate.role,
          addedBy: "auto",
        },
      });
      activeAccountIds.add(account.id);
      activeHandleKeys.add(handleKey);
      activeCount += 1;
      added += 1;
    }

    return {
      added,
      skippedAlreadyTracked,
      skippedRemoved,
      skippedCap,
      totalActive: activeCount,
    };
  });

  return {
    added: phase1.added + phase2.added,
    skippedAlreadyTracked:
      phase1.skippedAlreadyTracked + phase2.skippedAlreadyTracked,
    skippedRemoved: phase1.skippedRemoved + phase2.skippedRemoved,
    skippedCap: phase1.skippedCap + phase2.skippedCap,
    totalActive: phase2.totalActive,
    matchedNicheKeys,
  };
}

async function loadDiscoveryProjectContext(
  projectId: string,
  brainChannels:
    | ReadonlyArray<{ name: string; url?: string; note?: string }>
    | undefined,
): Promise<{
  businessName: string | null;
  websiteUrl: string | null;
  ownHandleKeys: Set<string>;
}> {
  const ownHandleKeys = new Set<string>();
  for (const channel of brainChannels ?? []) {
    if (!channel.url) continue;
    const extracted = extractProfileCandidateFromUrl(channel.url);
    if (extracted) {
      ownHandleKeys.add(`${extracted.platform}:${extracted.canonicalHandle}`);
    }
  }

  let businessName: string | null = null;
  let websiteUrl: string | null = null;

  if (typeof prisma?.project?.findUnique === "function") {
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      select: {
        name: true,
        websiteUrl: true,
        socialConnections: {
          where: { status: "CONNECTED" },
          select: { provider: true, externalHandle: true },
        },
      },
    });
    if (project) {
      businessName = project.name?.trim() || null;
      websiteUrl = project.websiteUrl?.trim() || null;
      for (const conn of project.socialConnections ?? []) {
        const provider = conn.provider.trim().toLowerCase();
        if (!conn.externalHandle || !isTrendPlatformKey(provider)) continue;
        const canonicalHandle = canonicalizeTrendHandle(
          provider,
          conn.externalHandle,
        );
        if (canonicalHandle) {
          ownHandleKeys.add(`${provider}:${canonicalHandle}`);
        }
      }
    }
  }

  return { businessName, websiteUrl, ownHandleKeys };
}

/**
 * Bounded background backfill for live CMO Projects that have never had their
 * Trend Radar watchlist seeded yet (zero active or removed `ProjectTrendSource`
 * rows). Safe to call from `/sync/trend-radar`.
 */
export async function seedUnseededCmoTrendWatchlists(
  options: {
    maxProjects?: number;
    shouldContinue?: () => boolean;
    now?: Date;
  } = {},
): Promise<SeedUnseededCmoWatchlistsResult> {
  const result: SeedUnseededCmoWatchlistsResult = {
    checked: 0,
    seededProjects: 0,
    accountsAdded: 0,
  };
  if (!hasTrendWatchlistTables()) return result;

  const maxProjects = Math.max(
    0,
    Math.trunc(options.maxProjects ?? MAX_BACKFILL_PROJECTS_PER_TICK),
  );
  if (maxProjects === 0) return result;

  const shouldContinue = options.shouldContinue ?? (() => true);
  const cusos = await listCusosWithApprovedStrategy();
  let seededAttempted = 0;

  for (const cuso of cusos) {
    if (seededAttempted >= maxProjects || !shouldContinue()) break;
    result.checked += 1;
    if (await isEvalCusoProject(cuso.projectId)) continue;
    const anySource = await prisma.projectTrendSource.findFirst({
      where: { projectId: cuso.projectId },
      select: { id: true },
    });
    if (anySource) continue;

    seededAttempted += 1;
    const seeded = await trySeedProjectTrendWatchlist(cuso.projectId, {
      onlyIfNeverSeeded: true,
      now: options.now,
    });
    if (seeded && seeded.added > 0) {
      result.seededProjects += 1;
      result.accountsAdded += seeded.added;
    }
  }

  return result;
}

/**
 * Syncs one `TrackedCompetitor`'s multi-platform handles into `ProjectTrendSource`
 * within `MAX_PROJECT_TREND_SOURCES = 15`. Never deletes or modifies
 * `addedBy === "member"` rows and never resurrects member-removed rows.
 */
export async function syncCompetitorTrendSources(
  projectId: string,
  trackedCompetitorId: string,
  options: { now?: Date } = {},
): Promise<SyncCompetitorTrendSourcesResult> {
  const now = options.now ?? new Date();
  const brandBrainRow = await getBrandBrain(projectId);
  const parsedBrain = parseBrandBrain(brandBrainRow?.body);
  const gtmModel: CmoGtmModel | null = parsedBrain?.gtmModel ?? null;
  const orderedPlatforms = trendPlatformOrderForGtmModel(gtmModel);

  return prisma.$transaction(async (tx) => {
    await lockProjectWatchlist(tx, projectId);

    const competitor = await tx.trackedCompetitor.findFirst({
      where: { id: trackedCompetitorId, projectId },
      select: COMPETITOR_HANDLES_SELECT,
    });

    const desiredCandidates =
      competitor && competitor.removedAt === null
        ? extractCompetitorHandleCandidates(
            competitor,
            gtmModel,
            orderedPlatforms,
          )
        : [];

    const existingSources = await tx.projectTrendSource.findMany({
      where: { projectId },
      select: {
        id: true,
        trendAccountId: true,
        trackedCompetitorId: true,
        addedBy: true,
        removedAt: true,
        trendAccount: {
          select: { platform: true, canonicalHandle: true },
        },
      },
    });

    const desiredHandleKeys = new Set<string>();
    const uniqueDesiredCandidates: CompetitorHandleCandidate[] = [];
    for (const candidate of desiredCandidates) {
      const handleKey = `${candidate.platform}:${candidate.canonicalHandle}`;
      if (!desiredHandleKeys.has(handleKey)) {
        desiredHandleKeys.add(handleKey);
        uniqueDesiredCandidates.push(candidate);
      }
    }

    let added = 0;
    let removed = 0;
    let skippedMemberOwned = 0;
    let skippedRemoved = 0;
    let skippedCap = 0;

    const activeAccountIds = new Set<string>();
    const removedAccountIds = new Set<string>();
    const activeHandleKeys = new Set<string>();
    const removedHandleKeys = new Set<string>();

    for (const source of existingSources) {
      const handleKey = `${fromPrismaTrendPlatform(source.trendAccount.platform)}:${source.trendAccount.canonicalHandle}`;
      if (source.removedAt !== null) {
        removedAccountIds.add(source.trendAccountId);
        removedHandleKeys.add(handleKey);
        continue;
      }
      if (
        source.trackedCompetitorId === trackedCompetitorId &&
        !desiredHandleKeys.has(handleKey)
      ) {
        if (source.addedBy === "member" || source.addedBy === "cuso") {
          skippedMemberOwned += 1;
          activeAccountIds.add(source.trendAccountId);
          activeHandleKeys.add(handleKey);
          continue;
        }
        // Hard-delete stale auto-synced join rows (never global TrendAccount)
        // so `removedAt` tombstones stay strictly for explicit member removals.
        await tx.projectTrendSource.delete({
          where: { id: source.id },
        });
        removed += 1;
        continue;
      }
      activeAccountIds.add(source.trendAccountId);
      activeHandleKeys.add(handleKey);
    }

    let activeCount = activeAccountIds.size;

    for (const candidate of uniqueDesiredCandidates) {
      const handleKey = `${candidate.platform}:${candidate.canonicalHandle}`;
      if (activeHandleKeys.has(handleKey)) continue;
      if (removedHandleKeys.has(handleKey)) {
        skippedRemoved += 1;
        continue;
      }
      if (activeCount >= MAX_PROJECT_TREND_SOURCES) {
        skippedCap += 1;
        continue;
      }
      const account = await upsertGlobalTrendAccount(tx, {
        platform: candidate.platform,
        canonicalHandle: candidate.canonicalHandle,
        displayName: candidate.displayName,
        profileUrl: null,
        reactivateIfInactive: false,
        now,
      });
      if (activeAccountIds.has(account.id)) continue;
      if (removedAccountIds.has(account.id)) {
        skippedRemoved += 1;
        continue;
      }
      await tx.projectTrendSource.create({
        data: {
          projectId,
          trendAccountId: account.id,
          trackedCompetitorId,
          role: "COMPETITOR",
          addedBy: "auto",
        },
      });
      activeAccountIds.add(account.id);
      activeHandleKeys.add(handleKey);
      activeCount += 1;
      added += 1;
    }

    return {
      added,
      removed,
      skippedMemberOwned,
      skippedRemoved,
      skippedCap,
    };
  });
}

function hasTrendWatchlistTables(): boolean {
  return (
    typeof prisma?.projectTrendSource?.findMany === "function" &&
    typeof prisma?.trendAccount?.findUnique === "function" &&
    typeof prisma?.$transaction === "function"
  );
}

/**
 * Fail-open post-save hook for Brand Brain updates. Never throws so a Brand
 * Brain save is never blocked by Trend Radar seeding.
 */
export async function trySeedProjectTrendWatchlist(
  projectId: string,
  options?: SeedProjectTrendWatchlistOptions,
): Promise<SeedProjectTrendWatchlistResult | null> {
  if (!hasTrendWatchlistTables()) return null;
  try {
    return await seedProjectTrendWatchlist(projectId, options);
  } catch (error) {
    recordCoreWarning(
      {
        operation: "trend_watchlist_auto_seed",
        project: { id: projectId },
      },
      {
        message: "Could not auto-seed Trend Radar watchlist",
        why: "Watchlist seeding threw after Brand Brain save",
        fix: "Brand Brain was saved; watchlist seeding retries on the next save or manual add.",
      },
      { failure: messageSafeErrorFields(error) },
    );
    return null;
  }
}

/**
 * Fail-open post-save hook for TrackedCompetitor mutations. Never throws so
 * competitor edits are never blocked by Trend Radar watchlist syncing.
 */
export async function trySyncCompetitorTrendSources(
  projectId: string,
  trackedCompetitorId: string,
  options?: { now?: Date },
): Promise<SyncCompetitorTrendSourcesResult | null> {
  if (!hasTrendWatchlistTables()) return null;
  try {
    return await syncCompetitorTrendSources(
      projectId,
      trackedCompetitorId,
      options,
    );
  } catch (error) {
    recordCoreWarning(
      {
        operation: "trend_watchlist_competitor_sync",
        project: { id: projectId },
      },
      {
        message: "Could not sync competitor handles into Trend Radar watchlist",
        why: "Watchlist sync threw after competitor update",
        fix: "Competitor changes were saved; watchlist sync retries on the next update.",
      },
      {
        trackedCompetitorId,
        failure: messageSafeErrorFields(error),
      },
    );
    return null;
  }
}
