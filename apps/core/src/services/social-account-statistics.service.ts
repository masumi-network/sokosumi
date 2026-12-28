import { Prisma } from "@sokosumi/database";
import {
  fetchSocialAccountStatisticsPage,
  type XIncrementalSyncPlan,
} from "@/clients/social-post-providers/account-statistics";
import {
  isProjectSocialProvider,
  type ProjectSocialProvider,
} from "@/config/social-providers";
import { badRequest, conflict, notFound } from "@/helpers/error";
import { parseCursorPagination } from "@/helpers/pagination";
import { projectSocialConnectionSummary } from "@/helpers/project-social-connection-summary";
import { strongSocialAccountPostIds } from "@/helpers/social-account-post-strong";
import {
  buildSocialPerformanceConsistency,
  consistencyLookbackStart,
  emptySocialPerformanceConsistency,
} from "@/helpers/social-performance-consistency";
import {
  buildSocialPerformanceHeadline,
  emptySocialPerformanceHeadline,
} from "@/helpers/social-performance-headline";
import {
  suggestBestPostingTimes,
  suggestedTimesLookbackStart,
} from "@/helpers/social-suggested-times";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import {
  type SocialAccountMetric,
  type SocialAccountPostMedia,
  type SocialAccountStatistics,
  socialAccountMetricSchema,
  socialAccountPostSchema,
  socialAccountStatisticsAccountSchema,
  socialAccountStatisticsPageSchema,
  socialAccountStatisticsProviderPageSchema,
  socialAccountStatisticsSchema,
} from "@/schemas/social-account-statistics.schema";
import {
  type SocialPostMetrics,
  socialPostMetricsSchema,
} from "@/schemas/social-post-statistics.schema";
import {
  connectionExecutorUserId,
  listProjectSocialConnections,
} from "@/services/project-social-connections.service";
import { recordSocialPerformanceSnapshot } from "@/services/social-performance-snapshots.service";
import { socialSyncReadModel } from "@/services/social-sync-read";

interface AccountStatisticsScope {
  workspaceId: string;
  /** When omitted, every connected account in the workspace is in scope. */
  projectId?: string;
}
interface ListSocialAccountStatisticsInput extends AccountStatisticsScope {
  provider?: string;
  connectionId?: string;
  publishedFrom?: Date;
  publishedUntil?: Date;
  cursor?: string;
  limit?: number;
}

function mapAccountPosts(
  rows: Array<{
    id?: string;
    publishedAt: Date | null;
    metrics: Prisma.JsonValue;
    additionalMetrics: Prisma.JsonValue;
    connection: { provider: string };
  }>,
) {
  return rows.flatMap((row) => {
    if (!isProjectSocialProvider(row.connection.provider)) return [];
    const metrics = socialPostMetricsSchema.safeParse(row.metrics).data;
    if (!metrics) return [];
    const additionalMetrics = Array.isArray(row.additionalMetrics)
      ? row.additionalMetrics.flatMap((metric) => {
          if (
            !metric ||
            typeof metric !== "object" ||
            !("key" in metric) ||
            typeof metric.key !== "string"
          )
            return [];
          const value =
            "value" in metric && typeof metric.value === "number"
              ? metric.value
              : null;
          return [{ key: metric.key, value, period: null, unit: null }];
        })
      : [];
    return [
      {
        ...(row.id ? { id: row.id } : {}),
        provider: row.connection.provider as ProjectSocialProvider,
        publishedAt: row.publishedAt,
        metrics,
        additionalMetrics,
      },
    ];
  });
}

type PersistedSocialAccountPostMedia = {
  kind: SocialAccountPostMedia["kind"];
  url: string;
  thumbnailUrl: string | null;
};

function persistPostMedia(
  media: SocialAccountPostMedia[],
): Prisma.InputJsonValue {
  return media.map(
    (item): PersistedSocialAccountPostMedia => ({
      kind: item.kind,
      url: item.url,
      thumbnailUrl: item.thumbnailUrl,
    }),
  );
}

function parseStoredPostMetrics(
  value: Prisma.JsonValue,
): SocialPostMetrics | null {
  return socialPostMetricsSchema.safeParse(value).data ?? null;
}

function parseStoredAdditionalMetrics(
  value: Prisma.JsonValue,
): SocialAccountMetric[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((metric) => {
    const parsed = socialAccountMetricSchema.safeParse(metric).data;
    return parsed ? [parsed] : [];
  });
}

/** Null means "not measured this fetch". Zero is a real measurement. */
function mergePostMetrics(
  incoming: SocialPostMetrics,
  previous: SocialPostMetrics | null,
): Prisma.InputJsonObject {
  return {
    ...(incoming.clicks != null || previous?.clicks != null
      ? { clicks: incoming.clicks ?? previous?.clicks }
      : {}),
    views: incoming.views ?? previous?.views ?? null,
    impressions: incoming.impressions ?? previous?.impressions ?? null,
    likes: incoming.likes ?? previous?.likes ?? null,
    comments: incoming.comments ?? previous?.comments ?? null,
    shares: incoming.shares ?? previous?.shares ?? null,
    saves: incoming.saves ?? previous?.saves ?? null,
  };
}

function mergeAdditionalMetrics(
  incoming: SocialAccountMetric[],
  previous: SocialAccountMetric[],
): Prisma.InputJsonValue[] {
  const merged = new Map<string, SocialAccountMetric>();
  for (const metric of previous) merged.set(metric.key, metric);
  for (const metric of incoming) {
    const stored = merged.get(metric.key);
    merged.set(metric.key, {
      key: metric.key,
      value: metric.value ?? stored?.value ?? null,
      period: metric.period ?? stored?.period ?? null,
      unit: metric.unit ?? stored?.unit ?? null,
    });
  }
  return [...merged.values()].map((metric) => ({ ...metric }));
}

const EMPTY_STATISTICS: SocialAccountStatistics = {
  metrics: [],
  fetchedAt: null,
  refreshAttemptedAt: null,
  error: null,
  historyNextCursor: null,
  historyComplete: false,
  historyFetchedAt: null,
  historyError: null,
  metricWarning: null,
  consecutiveFailures: 0,
};

type StatisticsConnection = Prisma.ProjectSocialConnectionGetPayload<{
  include: { _count: { select: { accountPosts: true } } };
}>;

function accountFromRecord(record: StatisticsConnection) {
  const summary = projectSocialConnectionSummary(record);
  if (!summary) return null;
  const statistics =
    socialAccountStatisticsSchema.safeParse(record.statistics).data ?? null;
  return socialAccountStatisticsAccountSchema.parse({
    ...summary,
    statistics,
    postCount: record._count.accountPosts,
    sync: socialSyncReadModel({
      status: record.status,
      provider: record.provider,
      performanceHeadFetchedAt: record.performanceHeadFetchedAt,
      performanceRefreshAttemptedAt: record.performanceRefreshAttemptedAt,
      performanceRefreshRequestedAt: record.performanceRefreshRequestedAt,
      statistics,
    }),
  });
}

/** Reuse the connected-account Project/workspace guard; raw credentials never leave Core. */
async function scopedConnections(input: AccountStatisticsScope) {
  if (!input.projectId) {
    const records = await prisma.projectSocialConnection.findMany({
      where: {
        project: { workspaceId: input.workspaceId },
        status: { not: "disconnected" },
      },
      include: { _count: { select: { accountPosts: true } } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    return records.flatMap((record) => {
      const account = accountFromRecord(record);
      return account ? [{ record, account }] : [];
    });
  }
  const summaries = await listProjectSocialConnections({
    projectId: input.projectId,
    workspaceId: input.workspaceId,
  });
  const records = await prisma.projectSocialConnection.findMany({
    where: {
      id: { in: summaries.map((account) => account.id) },
      projectId: input.projectId,
      project: { workspaceId: input.workspaceId },
      status: { not: "disconnected" },
    },
    include: { _count: { select: { accountPosts: true } } },
  });
  return records.flatMap((record) => {
    const summary = summaries.find((account) => account.id === record.id);
    const account = accountFromRecord(record);
    return summary && account ? [{ record, account }] : [];
  });
}

/** Hours that already earned engagement. Empty when history is too thin. */
export async function listSuggestedPostingTimes(input: {
  projectId: string;
  workspaceId: string;
  connectionId: string;
  timezone: string;
  now?: Date;
}) {
  const accounts = await scopedConnections(input);
  if (!accounts.some(({ account }) => account.id === input.connectionId))
    throw notFound("Project social connection not found");
  const now = input.now ?? new Date();
  const rows = await prisma.socialAccountPost.findMany({
    where: {
      connectionId: input.connectionId,
      publishedAt: { gte: suggestedTimesLookbackStart(now) },
    },
    select: {
      publishedAt: true,
      metrics: true,
      additionalMetrics: true,
      connection: { select: { provider: true } },
    },
  });
  return {
    hours: suggestBestPostingTimes({
      posts: mapAccountPosts(rows),
      timezone: input.timezone,
      now,
    }),
  };
}

function selectedConnections(
  allAccounts: Awaited<ReturnType<typeof scopedConnections>>,
  input: Pick<ListSocialAccountStatisticsInput, "provider" | "connectionId">,
) {
  if (
    input.connectionId &&
    !allAccounts.some(({ account }) => account.id === input.connectionId)
  )
    throw notFound("Project social connection not found");
  return allAccounts.filter(
    ({ account }) =>
      (!input.provider || account.provider === input.provider) &&
      (!input.connectionId || account.id === input.connectionId),
  );
}

function statisticsPostWhere(
  selected: Awaited<ReturnType<typeof selectedConnections>>,
  input: Pick<
    ListSocialAccountStatisticsInput,
    "publishedFrom" | "publishedUntil"
  >,
): Prisma.SocialAccountPostWhereInput {
  return {
    connectionId: { in: selected.map(({ account }) => account.id) },
    ...(input.publishedFrom || input.publishedUntil
      ? {
          publishedAt: {
            ...(input.publishedFrom ? { gte: input.publishedFrom } : {}),
            ...(input.publishedUntil ? { lte: input.publishedUntil } : {}),
          },
        }
      : {}),
  };
}

function accountLabel(account: {
  displayName: string | null;
  externalHandle: string | null;
  provider: string;
  id: string;
}) {
  return account.displayName ?? account.externalHandle ?? account.provider;
}

/** Cached provider history only. Account totals are independent of the post page/date range. */
export async function listSocialAccountStatistics(
  input: ListSocialAccountStatisticsInput,
) {
  const allAccounts = await scopedConnections(input);
  const selected = selectedConnections(allAccounts, input);
  const where = statisticsPostWhere(selected, input);
  const { cursor, take } = parseCursorPagination(input);
  if (
    cursor &&
    !(await prisma.socialAccountPost.findFirst({
      where: { ...where, id: cursor },
      select: { id: true },
    }))
  )
    throw badRequest(
      "Statistics cursor is outside the selected account history",
    );
  const postSelect = {
    id: true,
    publishedAt: true,
    metrics: true,
    additionalMetrics: true,
    connection: { select: { provider: true } },
  } as const;
  const [rows, cohort, consistencyRows] = await Promise.all([
    prisma.socialAccountPost.findMany({
      where,
      include: { connection: { select: { provider: true } } },
      orderBy: [
        { publishedAt: { sort: "desc", nulls: "last" } },
        { id: "desc" },
      ],
      take: take + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    }),
    selected.length
      ? prisma.socialAccountPost.findMany({
          where,
          select: postSelect,
        })
      : Promise.resolve([]),
    selected.length === 0
      ? Promise.resolve([])
      : prisma.socialAccountPost.findMany({
          where: {
            connectionId: { in: selected.map(({ account }) => account.id) },
            publishedAt: { gte: consistencyLookbackStart() },
          },
          select: postSelect,
        }),
  ]);
  const winners = strongSocialAccountPostIds(
    mapAccountPosts(cohort).flatMap((post) =>
      post.id ? [{ ...post, id: post.id }] : [],
    ),
  );
  const accountById = new Map(
    allAccounts.map(({ account }) => [account.id, account]),
  );
  const posts = rows.slice(0, take).map((row) =>
    socialAccountPostSchema.parse({
      ...row,
      provider: row.connection.provider,
      strong: winners.has(row.id),
      canRecycle:
        accountById.get(row.connectionId)?.status === "active" &&
        row.text.trim().length > 0,
    }),
  );
  return socialAccountStatisticsPageSchema.parse({
    accounts: allAccounts.map(({ account }) => account),
    posts,
    nextCursor: rows.length > take ? (posts.at(-1)?.id ?? null) : null,
    headline: selected.length
      ? buildSocialPerformanceHeadline({
          posts: mapAccountPosts(cohort),
          publishedFrom: input.publishedFrom,
          publishedUntil: input.publishedUntil,
        })
      : emptySocialPerformanceHeadline,
    consistency: selected.length
      ? buildSocialPerformanceConsistency({
          posts: mapAccountPosts(consistencyRows),
        })
      : emptySocialPerformanceConsistency,
  });
}

/** Every matching cached post, unpaged, for a download. Does not refresh providers. */
export async function exportSocialAccountStatistics(
  input: Omit<ListSocialAccountStatisticsInput, "cursor" | "limit">,
) {
  const allAccounts = await scopedConnections(input);
  const selected = selectedConnections(allAccounts, input);
  const where = statisticsPostWhere(selected, input);
  const rows = selected.length
    ? await prisma.socialAccountPost.findMany({
        where,
        include: { connection: { select: { provider: true } } },
        orderBy: [
          { publishedAt: { sort: "desc", nulls: "last" } },
          { id: "desc" },
        ],
      })
    : [];
  const names = new Map(
    selected.map(({ account }) => [account.id, accountLabel(account)]),
  );
  return {
    posts: rows.map((row) =>
      socialAccountPostSchema.parse({
        ...row,
        provider: row.connection.provider,
      }),
    ),
    accountName: (connectionId: string) =>
      names.get(connectionId) ?? connectionId,
    publishedFrom: input.publishedFrom,
    publishedUntil: input.publishedUntil,
  };
}

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const X_REFRESH_MAX_AGE_DAYS = 30;
const X_NUMERIC_ID = /^\d{1,19}$/;

/**
 * Picks stored X posts due for age-decayed single-pass metric refresh:
 * - 0-3d old: refresh on every daily head sync (>= 18h since last fetch, or fresh)
 * - 4-14d old: refresh every 3 days (>= 72h since last fetch)
 * - 15-30d old: refresh every 7 days (>= 168h since last fetch)
 * - >30d old or reposts: frozen (0 reads)
 */
export function selectDueXPostIdsForRefresh(
  posts: ReadonlyArray<{
    externalId: string;
    publishedAt: Date | null;
    fetchedAt: Date;
    postKind?: string;
  }>,
  now: Date = new Date(),
): string[] {
  const nowMs = now.getTime();
  const due: string[] = [];
  const seen = new Set<string>();
  for (const post of posts) {
    if (
      post.postKind === "repost" ||
      !post.publishedAt ||
      !X_NUMERIC_ID.test(post.externalId) ||
      seen.has(post.externalId)
    ) {
      continue;
    }
    const ageMs = nowMs - post.publishedAt.getTime();
    if (ageMs > X_REFRESH_MAX_AGE_DAYS * DAY_MS) continue;
    const sinceFetchMs = nowMs - post.fetchedAt.getTime();
    let minIntervalMs: number;
    if (ageMs <= 3 * DAY_MS) {
      // Fresh posts fetched before or right at publish time still qualify on first sync.
      if (post.fetchedAt.getTime() <= post.publishedAt.getTime()) {
        seen.add(post.externalId);
        due.push(post.externalId);
        continue;
      }
      minIntervalMs = 18 * HOUR_MS;
    } else if (ageMs <= 14 * DAY_MS) {
      minIntervalMs = 72 * HOUR_MS;
    } else {
      minIntervalMs = 168 * HOUR_MS;
    }
    if (sinceFetchMs >= minIntervalMs) {
      seen.add(post.externalId);
      due.push(post.externalId);
    }
  }
  return due;
}

function latestNumericSnowflakeId(
  ids: ReadonlyArray<{ externalId: string }>,
): string | null {
  let latest: bigint | null = null;
  for (const row of ids) {
    if (!X_NUMERIC_ID.test(row.externalId)) continue;
    const value = BigInt(row.externalId);
    if (latest === null || value > latest) latest = value;
  }
  return latest !== null ? latest.toString() : null;
}

/** One provider page per request; continuations use only the server's cached cursor. */
export async function refreshSocialAccountStatistics(
  input: AccountStatisticsScope & {
    projectId: string;
    userId: string;
    connectionId: string;
    continueHistory?: boolean;
    /** Latest page + profile without restarting an archive cursor. */
    refreshHead?: boolean;
    signal?: AbortSignal;
  },
) {
  input.signal?.throwIfAborted();
  const accounts = await scopedConnections(input);
  const target = accounts.find(
    ({ account }) => account.id === input.connectionId,
  );
  if (!target) throw notFound("Project social connection not found");
  const { record, account } = target;
  if (record.status !== "active")
    throw badRequest("Reconnect the account before refreshing statistics");
  if (!isProjectSocialProvider(record.provider))
    throw badRequest("Unsupported social account provider");
  const previous =
    socialAccountStatisticsSchema.safeParse(record.statistics).data ??
    EMPTY_STATISTICS;
  if (input.continueHistory && previous.historyComplete)
    return { account, importedPostCount: 0 };
  if (
    input.continueHistory &&
    !input.refreshHead &&
    !previous.historyNextCursor
  )
    throw badRequest("Refresh the account before continuing its history");
  const now = new Date();
  const attemptedAt = now.toISOString();
  let xIncrementalSync: XIncrementalSyncPlan | undefined;
  if (
    record.provider === "x" &&
    Boolean(input.refreshHead) &&
    !input.continueHistory &&
    previous.historyFetchedAt !== null
  ) {
    const recentCutoff = new Date(
      now.getTime() - X_REFRESH_MAX_AGE_DAYS * DAY_MS,
    );
    const [latestRows, recentRows] = await Promise.all([
      prisma.socialAccountPost.findMany({
        where: { connectionId: record.id },
        orderBy: [
          { publishedAt: { sort: "desc", nulls: "last" } },
          { id: "desc" },
        ],
        take: 25,
        select: { externalId: true },
      }),
      prisma.socialAccountPost.findMany({
        where: {
          connectionId: record.id,
          postKind: { not: "repost" },
          publishedAt: { gte: recentCutoff },
        },
        orderBy: [{ publishedAt: "desc" }, { id: "desc" }],
        select: {
          externalId: true,
          publishedAt: true,
          fetchedAt: true,
          postKind: true,
        },
      }),
    ]);
    const sinceId = latestNumericSnowflakeId(latestRows);
    if (sinceId !== null) {
      xIncrementalSync = {
        sinceId,
        refreshIds: selectDueXPostIdsForRefresh(recentRows, now),
      };
    }
  }
  let snapshot: SocialAccountStatistics;
  const preservePostMetrics = new Set<string>();
  let profileMeasured = false;
  let subscriptionType: string | null = null;
  let headFetchedAt: Date | null = null;
  let posts: ReturnType<
    typeof socialAccountStatisticsProviderPageSchema.parse
  >["posts"] = [];
  try {
    const page = socialAccountStatisticsProviderPageSchema.parse(
      await fetchSocialAccountStatisticsPage({
        provider: record.provider,
        connectedAccountId: record.composioConnectedAccountId,
        executorUserId: connectionExecutorUserId(record),
        externalAccountId: record.externalAccountId,
        externalHandle: record.externalHandle,
        cursor: input.continueHistory ? previous.historyNextCursor : null,
        includeProfile: !input.continueHistory || Boolean(input.refreshHead),
        ...(xIncrementalSync ? { xIncrementalSync } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
      }),
    );
    input.signal?.throwIfAborted();
    const fetchedAt = new Date().toISOString();
    subscriptionType = record.provider === "x" ? page.subscriptionType : null;
    const measuredProfile =
      page.accountMetrics !== null &&
      page.accountMetrics.some((metric) => metric.value !== null);
    const refreshProfile =
      measuredProfile && !(page.accountError && previous.metrics.length > 0);
    profileMeasured = refreshProfile;
    for (const post of page.posts) {
      if (!Object.values(post.metrics).some((value) => value !== null))
        preservePostMetrics.add(post.externalId);
    }
    const historySucceeded = page.historyError === null;
    if ((!input.continueHistory || input.refreshHead) && historySucceeded)
      headFetchedAt = new Date(fetchedAt);
    // Verified partial rows remain useful even when the provider reports a history limit.
    const historyProgress = historySucceeded || page.posts.length > 0;
    const preserveHistory =
      Boolean(input.refreshHead) &&
      Boolean(
        previous.historyFetchedAt ||
          previous.historyNextCursor ||
          previous.historyComplete,
      );
    posts = page.posts;
    snapshot = {
      metrics: refreshProfile ? (page.accountMetrics ?? []) : previous.metrics,
      fetchedAt: refreshProfile ? fetchedAt : previous.fetchedAt,
      refreshAttemptedAt: attemptedAt,
      error:
        input.continueHistory && !input.refreshHead
          ? previous.error
          : (page.accountError ??
            (measuredProfile
              ? null
              : "No account metrics are available for this connection.")),
      historyNextCursor: preserveHistory
        ? previous.historyNextCursor
        : historyProgress
          ? page.nextCursor
          : previous.historyNextCursor,
      historyComplete: preserveHistory
        ? previous.historyComplete
        : historySucceeded
          ? page.nextCursor === null
          : false,
      historyFetchedAt: preserveHistory
        ? previous.historyFetchedAt
        : historyProgress
          ? fetchedAt
          : previous.historyFetchedAt,
      historyError: preserveHistory ? previous.historyError : page.historyError,
      metricWarning: preserveHistory
        ? (page.historyError ?? page.metricWarning ?? previous.metricWarning)
        : input.continueHistory
          ? (page.metricWarning ?? previous.metricWarning)
          : page.metricWarning,
      consecutiveFailures: 0,
    };
  } catch {
    input.signal?.throwIfAborted();
    snapshot = input.refreshHead
      ? {
          ...previous,
          refreshAttemptedAt: attemptedAt,
          consecutiveFailures: (previous.consecutiveFailures ?? 0) + 1,
          metricWarning:
            "Latest posts could not be refreshed. Archive import progress is retained.",
        }
      : {
          ...previous,
          refreshAttemptedAt: attemptedAt,
          consecutiveFailures: (previous.consecutiveFailures ?? 0) + 1,
          error: input.continueHistory
            ? previous.error
            : "Unable to refresh account statistics. Check the connection and permissions.",
          historyError:
            "Unable to load account post history. Previous cached posts are retained.",
          historyComplete: false,
        };
  }
  const statistics: Prisma.InputJsonObject = {
    ...snapshot,
    metrics: snapshot.metrics.map((metric) => ({ ...metric })),
  };
  const result = await serializableTransaction(async (tx) => {
    const updated = await tx.projectSocialConnection.updateMany({
      where: {
        id: record.id,
        projectId: input.projectId,
        project: { workspaceId: input.workspaceId },
        status: "active",
        composioConnectedAccountId: record.composioConnectedAccountId,
        externalAccountId: record.externalAccountId,
        connectorUserId: record.connectorUserId,
        statistics: { equals: record.statistics ?? Prisma.DbNull },
      },
      data: {
        statistics,
        ...(subscriptionType !== null ? { subscriptionType } : {}),
        ...(headFetchedAt ? { performanceHeadFetchedAt: headFetchedAt } : {}),
      },
    });
    if (updated.count === 0)
      throw conflict(
        "Account statistics changed during refresh. Reload the account.",
      );
    const fetchedAt =
      headFetchedAt ?? new Date(snapshot.historyFetchedAt ?? attemptedAt);
    const storedPosts =
      posts.length === 0
        ? []
        : await tx.socialAccountPost.findMany({
            where: {
              connectionId: record.id,
              externalId: { in: posts.map((post) => post.externalId) },
            },
            select: {
              externalId: true,
              metrics: true,
              additionalMetrics: true,
            },
          });
    const storedByExternalId = new Map(
      storedPosts.map((row) => [row.externalId, row]),
    );
    for (const post of posts) {
      const stored = storedByExternalId.get(post.externalId);
      const data = {
        text: post.text,
        contentType: post.contentType,
        postKind: post.postKind,
        media: persistPostMedia(post.media),
        publishedAt: post.publishedAt ? new Date(post.publishedAt) : null,
        url: post.url,
        metrics: mergePostMetrics(
          post.metrics,
          stored ? parseStoredPostMetrics(stored.metrics) : null,
        ),
        additionalMetrics: mergeAdditionalMetrics(
          post.additionalMetrics,
          stored ? parseStoredAdditionalMetrics(stored.additionalMetrics) : [],
        ),
        fetchedAt,
      };
      await tx.socialAccountPost.upsert({
        where: {
          connectionId_externalId: {
            connectionId: record.id,
            externalId: post.externalId,
          },
        },
        create: {
          ...data,
          connectionId: record.id,
          externalId: post.externalId,
        },
        // All-null insights keep stored counters and their original age.
        // Partial insights keep any stored counter the fetch did not measure.
        update: preservePostMetrics.has(post.externalId)
          ? {
              text: data.text,
              contentType: data.contentType,
              postKind: data.postKind,
              media: data.media,
              publishedAt: data.publishedAt,
              url: data.url,
            }
          : data,
      });
      if (preservePostMetrics.has(post.externalId)) continue;
      const publishedStatistics: Prisma.InputJsonObject = {
        metrics: data.metrics,
        fetchedAt: fetchedAt.toISOString(),
        refreshAttemptedAt: attemptedAt,
        error: null,
      };
      await tx.socialPost.updateMany({
        where: {
          projectId: input.projectId,
          workspaceId: input.workspaceId,
          socialConnectionId: record.id,
          status: "PUBLISHED",
          publishedExternalId: post.externalId,
        },
        data: { statistics: publishedStatistics },
      });
    }
    if (
      profileMeasured ||
      posts.some((post) => !preservePostMetrics.has(post.externalId))
    ) {
      await recordSocialPerformanceSnapshot(tx, {
        connectionId: record.id,
        metrics: profileMeasured
          ? snapshot.metrics.map((metric) => ({ ...metric }))
          : null,
        profileFetchedAt:
          profileMeasured && snapshot.fetchedAt
            ? new Date(snapshot.fetchedAt)
            : null,
        fetchedAt,
      });
    }
    const postCount = await tx.socialAccountPost.count({
      where: { connectionId: record.id },
    });
    return {
      account: {
        ...account,
        subscriptionType: subscriptionType ?? account.subscriptionType,
        statistics: snapshot,
        postCount,
      },
      importedPostCount: new Set(posts.map((post) => post.externalId)).size,
    };
  }, "Account statistics changed during refresh. Reload the account.");
  return result;
}
