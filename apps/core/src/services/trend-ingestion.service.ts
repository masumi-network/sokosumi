import type { Prisma } from "@sokosumi/database";
import { MAX_PROJECT_TREND_SOURCES } from "@sokosumi/soko-bot";
import {
  createDefaultTrendProviderRegistry,
  sanitizeErrorDetail,
  type TrendProviderRegistry,
  type TrendTranscriptPlatform,
} from "@/clients/trend-providers";
import { getEnv } from "@/config/env";
import { jsonInput } from "@/helpers/prisma-json";
import prisma from "@/lib/db/prisma";
import { recordCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  type ExtractTrendPatternInput,
  type ExtractTrendPatternResult,
  extractTrendPattern,
} from "@/lib/trends/extractor";
import {
  BASELINE_WINDOW_DAYS,
  computeAccountBaseline,
  scoreTrendPost,
  type TrendPostInput,
} from "@/lib/trends/scoring";
import {
  bigIntToSafeNumber,
  fromPrismaTrendPlatform,
  numberToOptionalBigInt,
  toPrismaTrendPlatform,
  toTrendMediaType,
} from "./trend-shared.js";

const DAY_MS = 24 * 60 * 60 * 1_000;
const HOUR_MS = 60 * 60 * 1_000;

/** Single-flight lease duration held on a `TrendAccount` while polling. */
export const TREND_POLL_LEASE_MS = 5 * 60 * 1_000;

/** Default accounts claimed per background cron tick. */
export const DEFAULT_POLL_BATCH_SIZE = 10;

/** Hard ceiling on accounts claimed per tick. */
export const MAX_POLL_BATCH_SIZE = 50;

/** Maximum breakout LLM pattern extractions per poll run. */
export const DEFAULT_MAX_EXTRACTIONS_PER_RUN = 15;

/** Poll interval for accounts watched by at least one active Project (24h). */
export const WATCHED_POLL_INTERVAL_MS = 24 * HOUR_MS;

/** Poll interval for unreferenced accounts retained in the shared pool (72h). */
export const UNREFERENCED_POLL_INTERVAL_MS = 72 * HOUR_MS;

/** Retry delay when no provider credentials are configured for a platform (6h). */
export const UNCONFIGURED_RETRY_INTERVAL_MS = 6 * HOUR_MS;

/** Consecutive transient failures before marking an account `PAUSED`. */
export const MAX_CONSECUTIVE_ERRORS = 5;

/** Per-account minimum cooldown for on-demand Project refreshes (1h). */
export const ON_DEMAND_REFRESH_COOLDOWN_MS = HOUR_MS;

/** Maximum posts fetched per account from the provider in one poll. */
const PROVIDER_FETCH_POST_LIMIT = 30;

/** Maximum stored posts read back to build per-mode baselines. */
const BASELINE_FETCH_POST_LIMIT = 100;

const CLAIMED_ACCOUNT_SELECT = {
  id: true,
  platform: true,
  canonicalHandle: true,
  externalAccountId: true,
  displayName: true,
  profileUrl: true,
  consecutiveErrors: true,
  lastPolledAt: true,
  pollLeaseUntil: true,
  status: true,
  nicheLinks: {
    select: { nicheKey: true },
    take: 1,
  },
} as const satisfies Prisma.TrendAccountSelect;

type ClaimedAccountRow = Prisma.TrendAccountGetPayload<{
  select: typeof CLAIMED_ACCOUNT_SELECT;
}>;

const RECENT_POST_SELECT = {
  id: true,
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
  metricsRefreshedAt: true,
  transcript: true,
  pattern: {
    select: { id: true },
  },
} as const satisfies Prisma.TrendPostSelect;

type RecentPostRow = Prisma.TrendPostGetPayload<{
  select: typeof RECENT_POST_SELECT;
}>;

export interface PollDueTrendAccountsOptions {
  batchSize?: number;
  maxExtractionsPerRun?: number;
  now?: Date;
  shouldContinue?: () => boolean;
  registry?: TrendProviderRegistry;
  extractPattern?: (
    input: ExtractTrendPatternInput,
  ) => Promise<ExtractTrendPatternResult>;
}

export interface TrendIngestionRunSummary {
  claimed: number;
  polled: number;
  postsUpserted: number;
  breakoutsDetected: number;
  transcriptsFetched: number;
  patternsExtracted: number;
  extractionErrors: number;
  skippedNotConfigured: number;
  skippedCircuitOpen: number;
  markedNotFound: number;
  markedPrivate: number;
  paused: number;
  failed: number;
}

export interface RefreshProjectTrendAccountsOptions
  extends Omit<PollDueTrendAccountsOptions, "batchSize"> {
  maxAccounts?: number;
  cooldownMs?: number;
}

export interface RefreshProjectTrendAccountsResult
  extends TrendIngestionRunSummary {
  skippedCooldown: number;
  skippedLeased: number;
  skippedInactive: number;
}

function activeProviderSecrets(): Array<string | undefined> {
  try {
    const env = getEnv();
    return [
      env.SCRAPECREATORS_API_KEY,
      env.YOUTUBE_DATA_API_KEY,
      env.APIFY_API_TOKEN,
      env.META_AD_LIBRARY_ACCESS_TOKEN,
    ];
  } catch {
    return [];
  }
}

function sanitizeStoredError(message: string): string {
  const withoutUrls = message.replace(/https?:\/\/[^\s]+/gi, "[url]");
  return (
    sanitizeErrorDetail(withoutUrls, activeProviderSecrets(), 240) ??
    "provider error"
  );
}

function transientBackoffMs(consecutiveErrors: number): number {
  const exponent = Math.max(0, consecutiveErrors - 1);
  return Math.min(24 * HOUR_MS, HOUR_MS * 2 ** exponent);
}

function supportsLazyTranscript(
  platform: string,
  format: string,
): platform is TrendTranscriptPlatform {
  if (platform === "tiktok" || platform === "youtube") return true;
  return platform === "instagram" && format === "short_video";
}

function toScoringPostInput(
  row: RecentPostRow,
  platform: ReturnType<typeof fromPrismaTrendPlatform>,
): TrendPostInput {
  const views = bigIntToSafeNumber(row.views);
  const adEuReach = bigIntToSafeNumber(row.adEuReach);
  const adLastSeenAt =
    platform === "meta_ads"
      ? row.adActiveDays !== null && row.adActiveDays > 0
        ? new Date(row.publishedAt.getTime() + row.adActiveDays * DAY_MS)
        : row.metricsRefreshedAt
      : null;

  return {
    id: row.id,
    platform,
    format: toTrendMediaType(row.format),
    publishedAt: row.publishedAt,
    caption: row.caption,
    views,
    likes: row.likes,
    comments: row.comments,
    shares: row.shares,
    saves: row.saves,
    ...(platform === "meta_ads"
      ? {
          adStartedAt: row.publishedAt,
          adLastSeenAt,
          adActiveDays: row.adActiveDays,
          adEuReach,
        }
      : {}),
  };
}

function emptySummary(): TrendIngestionRunSummary {
  return {
    claimed: 0,
    polled: 0,
    postsUpserted: 0,
    breakoutsDetected: 0,
    transcriptsFetched: 0,
    patternsExtracted: 0,
    extractionErrors: 0,
    skippedNotConfigured: 0,
    skippedCircuitOpen: 0,
    markedNotFound: 0,
    markedPrivate: 0,
    paused: 0,
    failed: 0,
  };
}

async function tryAcquireAccountLease(
  accountId: string,
  now: Date,
  leaseUntil: Date,
  options: { requireDue?: boolean; cooldownCutoff?: Date } = {},
): Promise<boolean> {
  const conditions: Prisma.TrendAccountWhereInput[] = [
    { OR: [{ pollLeaseUntil: null }, { pollLeaseUntil: { lt: now } }] },
  ];
  if (options.requireDue) {
    conditions.push({
      OR: [{ nextPollAt: null }, { nextPollAt: { lte: now } }],
    });
  }
  if (options.cooldownCutoff) {
    conditions.push({
      OR: [
        { lastPolledAt: null },
        { lastPolledAt: { lte: options.cooldownCutoff } },
      ],
    });
  }
  const claimed = await prisma.trendAccount.updateMany({
    where: {
      id: accountId,
      status: "ACTIVE",
      AND: conditions,
    },
    data: { pollLeaseUntil: leaseUntil },
  });
  return claimed.count === 1;
}

async function pollSingleAccount(
  account: ClaimedAccountRow,
  context: {
    now: Date;
    shouldContinue: () => boolean;
    registry: TrendProviderRegistry;
    extractPattern: (
      input: ExtractTrendPatternInput,
    ) => Promise<ExtractTrendPatternResult>;
    maxExtractionsPerRun: number;
    extractionsAttempted: { count: number };
    summary: TrendIngestionRunSummary;
  },
): Promise<void> {
  const { now, shouldContinue, registry, extractPattern, summary } = context;
  const nowMs = now.getTime();
  const platform = fromPrismaTrendPlatform(account.platform);
  const prismaPlatform = toPrismaTrendPlatform(platform);

  try {
    const fetched = await registry.fetchAccountPosts({
      platform,
      handle: account.canonicalHandle,
      externalAccountId: account.externalAccountId,
      displayName: account.displayName,
      limit: PROVIDER_FETCH_POST_LIMIT,
    });

    if (fetched.status === "not_configured") {
      await prisma.trendAccount.update({
        where: { id: account.id },
        data: {
          pollLeaseUntil: null,
          nextPollAt: new Date(nowMs + UNCONFIGURED_RETRY_INTERVAL_MS),
        },
      });
      summary.skippedNotConfigured += 1;
      return;
    }

    if (fetched.status === "circuit_open") {
      const openTimes = fetched.providers
        .map((entry) => entry.openUntil?.getTime())
        .filter((ms): ms is number => typeof ms === "number" && ms > nowMs);
      const nextRetryMs =
        openTimes.length > 0 ? Math.min(...openTimes) : nowMs + HOUR_MS;
      await prisma.trendAccount.update({
        where: { id: account.id },
        data: {
          pollLeaseUntil: null,
          nextPollAt: new Date(nextRetryMs),
        },
      });
      summary.skippedCircuitOpen += 1;
      return;
    }

    if (fetched.status === "error") {
      const safeError = sanitizeStoredError(fetched.message);
      if (fetched.code === "not_found") {
        await prisma.trendAccount.update({
          where: { id: account.id },
          data: {
            status: "NOT_FOUND",
            lastError: safeError,
            lastPolledAt: now,
            nextPollAt: null,
            pollLeaseUntil: null,
          },
        });
        summary.markedNotFound += 1;
        return;
      }

      if (fetched.code === "private_account") {
        await prisma.trendAccount.update({
          where: { id: account.id },
          data: {
            status: "PRIVATE",
            lastError: safeError,
            lastPolledAt: now,
            nextPollAt: null,
            pollLeaseUntil: null,
          },
        });
        summary.markedPrivate += 1;
        return;
      }

      const nextErrors = account.consecutiveErrors + 1;
      const shouldPause = nextErrors >= MAX_CONSECUTIVE_ERRORS;
      await prisma.trendAccount.update({
        where: { id: account.id },
        data: {
          status: shouldPause ? "PAUSED" : "ACTIVE",
          consecutiveErrors: nextErrors,
          lastError: safeError,
          lastPolledAt: now,
          nextPollAt: shouldPause
            ? null
            : new Date(nowMs + transientBackoffMs(nextErrors)),
          pollLeaseUntil: null,
        },
      });
      if (shouldPause) {
        summary.paused += 1;
      } else {
        summary.failed += 1;
      }
      return;
    }

    // 1. Upsert fetched posts into global Tier-1 `trend_post`.
    const { account: snapshot, posts } = fetched.result;
    for (const post of posts) {
      await prisma.trendPost.upsert({
        where: {
          trendAccountId_externalPostId: {
            trendAccountId: account.id,
            externalPostId: post.externalPostId,
          },
        },
        create: {
          trendAccountId: account.id,
          platform: prismaPlatform,
          externalPostId: post.externalPostId,
          postUrl: post.postUrl,
          publishedAt: post.publishedAt,
          format: post.format,
          caption: post.caption,
          thumbnailUrl: post.thumbnailUrl,
          durationSec: post.durationSec,
          views: numberToOptionalBigInt(post.views),
          likes: post.likes,
          comments: post.comments,
          shares: post.shares,
          saves: post.saves,
          adActiveDays: post.adActiveDays,
          adEuReach: numberToOptionalBigInt(post.adEuReach),
          metricsRefreshedAt: now,
        },
        update: {
          postUrl: post.postUrl,
          publishedAt: post.publishedAt,
          format: post.format,
          caption: post.caption,
          thumbnailUrl: post.thumbnailUrl,
          durationSec: post.durationSec,
          views: numberToOptionalBigInt(post.views),
          likes: post.likes,
          comments: post.comments,
          shares: post.shares,
          saves: post.saves,
          adActiveDays: post.adActiveDays,
          adEuReach: numberToOptionalBigInt(post.adEuReach),
          metricsRefreshedAt: now,
        },
      });
      summary.postsUpserted += 1;
    }

    // 2. Recompute host-median baseline and score recent posts.
    const baselineCutoff = new Date(nowMs - BASELINE_WINDOW_DAYS * DAY_MS);
    const recentPosts = await prisma.trendPost.findMany({
      where: {
        trendAccountId: account.id,
        ...(platform === "meta_ads"
          ? {}
          : { publishedAt: { gte: baselineCutoff } }),
      },
      orderBy: [{ publishedAt: "desc" }, { id: "desc" }],
      take: BASELINE_FETCH_POST_LIMIT,
      select: RECENT_POST_SELECT,
    });

    const scoredEntries = recentPosts.map((row) => ({
      row,
      input: toScoringPostInput(row, platform),
    }));
    const baseline = computeAccountBaseline(
      scoredEntries.map((entry) => entry.input),
      platform,
      now,
    );

    const breakoutCandidates: Array<{
      row: RecentPostRow;
      primaryMultiple: number;
      secondaryMultiple: number;
      breakoutScore: number;
    }> = [];

    for (const { row, input } of scoredEntries) {
      const score = scoreTrendPost(input, baseline, now);
      await prisma.trendPost.update({
        where: { id: row.id },
        data: {
          primaryMetric: score.primaryMetric,
          secondaryMetric: score.secondaryMetric,
          primaryMultiple: score.primaryMultiple,
          breakoutScore: score.breakoutScore,
          isBreakout: score.isBreakout,
          metricsRefreshedAt: now,
        },
      });
      if (score.isBreakout) {
        summary.breakoutsDetected += 1;
        if (row.pattern === null) {
          breakoutCandidates.push({
            row,
            primaryMultiple: score.primaryMultiple,
            secondaryMultiple: score.secondaryMultiple,
            breakoutScore: score.breakoutScore,
          });
        }
      }
    }

    // 3. Selective lazy transcript + zero-tool LLM pattern extraction for unextracted breakouts.
    breakoutCandidates.sort(
      (a, b) =>
        b.breakoutScore - a.breakoutScore ||
        b.row.publishedAt.getTime() - a.row.publishedAt.getTime(),
    );
    const primaryNicheKey = account.nicheLinks[0]?.nicheKey ?? null;

    for (const candidate of breakoutCandidates) {
      if (
        context.extractionsAttempted.count >= context.maxExtractionsPerRun ||
        !shouldContinue()
      ) {
        break;
      }
      context.extractionsAttempted.count += 1;

      let transcript = candidate.row.transcript;
      if (
        transcript === null &&
        supportsLazyTranscript(platform, candidate.row.format)
      ) {
        const transcriptOutcome = await registry.fetchTranscript({
          platform,
          postUrl: candidate.row.postUrl,
          externalPostId: candidate.row.externalPostId,
        });
        if (
          transcriptOutcome.status === "ok" &&
          transcriptOutcome.result.transcript
        ) {
          transcript = transcriptOutcome.result.transcript;
          await prisma.trendPost.update({
            where: { id: candidate.row.id },
            data: { transcript },
          });
          summary.transcriptsFetched += 1;
        }
      }

      try {
        const extracted = await extractPattern({
          platform,
          format: candidate.row.format,
          caption: candidate.row.caption,
          transcript,
          thumbnailUrls: candidate.row.thumbnailUrl
            ? [candidate.row.thumbnailUrl]
            : [],
          primaryMultiple: candidate.primaryMultiple,
          secondaryMultiple: candidate.secondaryMultiple,
          adActiveDays: candidate.row.adActiveDays,
          nicheKey: primaryNicheKey,
        });

        await prisma.trendPattern.upsert({
          where: { trendPostId: candidate.row.id },
          create: {
            trendPostId: candidate.row.id,
            platform: prismaPlatform,
            patternTitle: extracted.extraction.patternTitle,
            hookType: extracted.extraction.hookType,
            formatArchetype: extracted.extraction.formatArchetype,
            hookTemplate: extracted.extraction.hookTemplate,
            structureSteps: jsonInput(extracted.extraction.structureSteps),
            visualMechanics: extracted.extraction.visualMechanics,
            ctaMechanism: extracted.extraction.ctaMechanism,
            whyItWorked: extracted.extraction.whyItWorked,
            nicheTags: extracted.extraction.nicheTags,
            isNonRepeatableNoise: extracted.extraction.isNonRepeatableNoise,
            extractionModel: extracted.extractionModel,
            extractionCostUsd: extracted.extractionCostUsd,
          },
          update: {},
        });
        summary.patternsExtracted += 1;
      } catch (error) {
        summary.extractionErrors += 1;
        recordCoreWarning(
          {
            operation: "trend_pattern_extract",
            trendAccountId: account.id,
            trendPostId: candidate.row.id,
          },
          {
            message: "Trend pattern extraction failed for one breakout post",
            why: "The extractor call or pattern persistence threw while polling this account.",
            fix: "The next poll retries extraction if the post remains unextracted.",
          },
          { failure: messageSafeErrorFields(error) },
        );
      }
    }

    // 4. Persist refreshed baseline, metadata, adaptive nextPollAt, and release lease.
    const activeWatchers = await prisma.projectTrendSource.count({
      where: { trendAccountId: account.id, removedAt: null },
    });
    const nextPollAt = new Date(
      nowMs +
        (activeWatchers > 0
          ? WATCHED_POLL_INTERVAL_MS
          : UNREFERENCED_POLL_INTERVAL_MS),
    );

    await prisma.trendAccount.update({
      where: { id: account.id },
      data: {
        ...(snapshot.externalAccountId !== null
          ? { externalAccountId: snapshot.externalAccountId }
          : {}),
        ...(snapshot.displayName !== null
          ? { displayName: snapshot.displayName }
          : {}),
        ...(snapshot.profileUrl !== null
          ? { profileUrl: snapshot.profileUrl }
          : {}),
        ...(snapshot.followerCount !== null
          ? { followerCount: numberToOptionalBigInt(snapshot.followerCount) }
          : {}),
        baselinePostCount: baseline.baselinePostCount,
        medianPrimary:
          baseline.baselinePostCount > 0 ? baseline.medianPrimary : null,
        medianSecondary:
          baseline.baselinePostCount > 0 ? baseline.medianSecondary : null,
        baselineUpdatedAt: now,
        lastPolledAt: now,
        nextPollAt,
        pollLeaseUntil: null,
        consecutiveErrors: 0,
        lastError: null,
      },
    });
    summary.polled += 1;
  } catch (error) {
    summary.failed += 1;
    recordCoreWarning(
      { operation: "trend_account_poll", trendAccountId: account.id },
      {
        message: "Trend account poll failed unexpectedly",
        why: "An unhandled error interrupted polling for this account.",
        fix: "The account lease is released with exponential backoff so a later sync retries.",
      },
      { failure: messageSafeErrorFields(error) },
    );
    const nextErrors = account.consecutiveErrors + 1;
    const shouldPause = nextErrors >= MAX_CONSECUTIVE_ERRORS;
    const safeError = sanitizeStoredError(
      error instanceof Error ? error.message : "unexpected poll error",
    );
    await prisma.trendAccount
      .update({
        where: { id: account.id },
        data: {
          status: shouldPause ? "PAUSED" : "ACTIVE",
          consecutiveErrors: nextErrors,
          lastError: safeError,
          lastPolledAt: now,
          nextPollAt: shouldPause
            ? null
            : new Date(nowMs + transientBackoffMs(nextErrors)),
          pollLeaseUntil: null,
        },
      })
      .catch(() => undefined);
  }
}

/**
 * Single-flight background poller for due global Tier-1 `TrendAccount` rows.
 * Acquires atomic 5-minute leases via conditional `updateMany` so concurrent
 * cron ticks never double-poll the same account.
 */
export async function pollDueTrendAccounts(
  options: PollDueTrendAccountsOptions = {},
): Promise<TrendIngestionRunSummary> {
  const now = options.now ?? new Date();
  const batchSize = Math.min(
    MAX_POLL_BATCH_SIZE,
    Math.max(1, Math.trunc(options.batchSize ?? DEFAULT_POLL_BATCH_SIZE)),
  );
  const maxExtractionsPerRun = Math.max(
    0,
    Math.trunc(options.maxExtractionsPerRun ?? DEFAULT_MAX_EXTRACTIONS_PER_RUN),
  );
  const shouldContinue = options.shouldContinue ?? (() => true);
  const registry = options.registry ?? createDefaultTrendProviderRegistry();
  const extractPattern = options.extractPattern ?? extractTrendPattern;
  const leaseUntil = new Date(now.getTime() + TREND_POLL_LEASE_MS);
  const summary = emptySummary();
  const extractionsAttempted = { count: 0 };

  if (!shouldContinue()) return summary;

  const candidates = await prisma.trendAccount.findMany({
    where: {
      status: "ACTIVE",
      AND: [
        { OR: [{ nextPollAt: null }, { nextPollAt: { lte: now } }] },
        { OR: [{ pollLeaseUntil: null }, { pollLeaseUntil: { lt: now } }] },
      ],
    },
    orderBy: [{ nextPollAt: "asc" }, { createdAt: "asc" }],
    take: batchSize * 2,
    select: CLAIMED_ACCOUNT_SELECT,
  });

  const claimedAccounts: ClaimedAccountRow[] = [];
  for (const candidate of candidates) {
    if (claimedAccounts.length >= batchSize || !shouldContinue()) break;
    const acquired = await tryAcquireAccountLease(
      candidate.id,
      now,
      leaseUntil,
      { requireDue: true },
    );
    if (acquired) {
      claimedAccounts.push(candidate);
      summary.claimed += 1;
    }
  }

  for (const account of claimedAccounts) {
    if (!shouldContinue()) {
      // Release unused claimed lease cleanly so the next tick picks it up right away.
      await prisma.trendAccount
        .update({
          where: { id: account.id },
          data: { pollLeaseUntil: null },
        })
        .catch(() => undefined);
      continue;
    }
    await pollSingleAccount(account, {
      now,
      shouldContinue,
      registry,
      extractPattern,
      maxExtractionsPerRun,
      extractionsAttempted,
      summary,
    });
  }

  return summary;
}

/**
 * Bounded on-demand refresh for one Project's watched `TrendAccount` rows.
 * Enforces per-account cooldown (default 1h) and single-flight leases so manual
 * refreshes cannot hammer upstream providers.
 */
export async function refreshProjectTrendAccounts(
  projectId: string,
  options: RefreshProjectTrendAccountsOptions = {},
): Promise<RefreshProjectTrendAccountsResult> {
  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  const cooldownMs = Math.max(
    0,
    Math.trunc(options.cooldownMs ?? ON_DEMAND_REFRESH_COOLDOWN_MS),
  );
  const maxAccounts = Math.min(
    MAX_PROJECT_TREND_SOURCES,
    Math.max(1, Math.trunc(options.maxAccounts ?? 5)),
  );
  const maxExtractionsPerRun = Math.max(
    0,
    Math.trunc(options.maxExtractionsPerRun ?? DEFAULT_MAX_EXTRACTIONS_PER_RUN),
  );
  const shouldContinue = options.shouldContinue ?? (() => true);
  const registry = options.registry ?? createDefaultTrendProviderRegistry();
  const extractPattern = options.extractPattern ?? extractTrendPattern;
  const leaseUntil = new Date(nowMs + TREND_POLL_LEASE_MS);

  const result: RefreshProjectTrendAccountsResult = {
    ...emptySummary(),
    skippedCooldown: 0,
    skippedLeased: 0,
    skippedInactive: 0,
  };
  const extractionsAttempted = { count: 0 };

  if (!shouldContinue()) return result;

  const sources = await prisma.projectTrendSource.findMany({
    where: { projectId, removedAt: null },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      trendAccount: {
        select: CLAIMED_ACCOUNT_SELECT,
      },
    },
  });

  const claimedAccounts: ClaimedAccountRow[] = [];
  for (const { trendAccount } of sources) {
    if (claimedAccounts.length >= maxAccounts || !shouldContinue()) break;

    if (trendAccount.status !== "ACTIVE") {
      result.skippedInactive += 1;
      continue;
    }
    if (
      trendAccount.pollLeaseUntil !== null &&
      trendAccount.pollLeaseUntil.getTime() >= nowMs
    ) {
      result.skippedLeased += 1;
      continue;
    }
    if (
      trendAccount.lastPolledAt !== null &&
      nowMs - trendAccount.lastPolledAt.getTime() < cooldownMs
    ) {
      result.skippedCooldown += 1;
      continue;
    }

    const acquired = await tryAcquireAccountLease(
      trendAccount.id,
      now,
      leaseUntil,
      { cooldownCutoff: new Date(nowMs - cooldownMs) },
    );
    if (!acquired) {
      result.skippedLeased += 1;
      continue;
    }
    claimedAccounts.push(trendAccount);
    result.claimed += 1;
  }

  for (const account of claimedAccounts) {
    if (!shouldContinue()) {
      await prisma.trendAccount
        .update({
          where: { id: account.id },
          data: { pollLeaseUntil: null },
        })
        .catch(() => undefined);
      continue;
    }
    await pollSingleAccount(account, {
      now,
      shouldContinue,
      registry,
      extractPattern,
      maxExtractionsPerRun,
      extractionsAttempted,
      summary: result,
    });
  }

  return result;
}
