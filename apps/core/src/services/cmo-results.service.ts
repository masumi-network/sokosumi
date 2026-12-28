import type { StoredBrandBrainBody } from "@sokosumi/soko-bot";
import prisma from "@/lib/db/prisma";
import { withDeadline } from "@/lib/with-deadline";
import type { CmoResults } from "@/schemas/cmo.schema";
import { socialAccountStatisticsSchema } from "@/schemas/social-account-statistics.schema";
import {
  type SocialPostMetrics,
  socialPostMetricsSchema,
  socialPostStatisticsSchema,
} from "@/schemas/social-post-statistics.schema";
import { parseBrandBrain } from "@/services/brand-brain.service";
import {
  type CusoTarget,
  lastCmoAdminRestartAt,
  requireCuso,
} from "@/services/cmo-cuso.service";
import { cmoHiredAt } from "@/services/cmo-production.service";
import { storedSearchConsole } from "@/services/cmo-seo-research.service";
import { parseSocialPostPlanning } from "@/services/marketing-strategy.service";
import {
  compareDemand,
  hasConversion,
  loadPostOutcomes,
  type PostOutcomes,
} from "./cmo-outcomes";
import { organicOutcomes } from "./cmo-seo-organic";
import { cmoSeoOutcomes } from "./cmo-seo-outcomes";

const ANALYTICS_TIMEOUT_MS = 8000;
const RESULTS_WINDOW_DAYS = 28;
const DEFAULT_SERIES_DAYS = 90;
const DAY_MS = 86_400_000;
const PUBLISHED_TAKE = 500;
const ACCOUNT_POSTS_TAKE = 2_000;
const TOP_POSTS_LIMIT = 3;

const FOLLOWER_METRIC_KEYS = [
  "followers_count",
  "follower_count",
  "subscriberCount",
  "followers",
  "fan_count",
] as const;

export type ResultsWindowDays = 30 | 90;

export interface ResultsPostRow {
  id: string;
  provider: string;
  text: string;
  publishedAt: Date | null;
  statistics: unknown;
  planning: unknown;
  socialConnectionId?: string | null;
  publishedExternalId?: string | null;
}

export interface ResultsAccountPostRow {
  connectionId: string;
  externalId: string;
  provider: string;
  postKind: string;
  publishedAt: Date | null;
  metrics: unknown;
}

export interface ResultsConnectionRow {
  id: string;
  provider: string;
  statistics: unknown;
}

export interface ResultsSnapshotRow {
  connectionId: string;
  date: Date;
  metrics: unknown;
}

export interface ResultsSearchConsoleSnapshot {
  payload: {
    from: string;
    to: string;
    totals: { clicks: number; impressions: number };
    previousTotals?: { clicks: number; impressions: number } | null;
  };
  observedAt: Date;
}

function nonNegativeInt(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.round(value);
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function utcDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addUtcDays(dateKey: string, offset: number): string {
  const base = new Date(`${dateKey}T00:00:00.000Z`);
  return new Date(base.getTime() + offset * DAY_MS).toISOString().slice(0, 10);
}

function normalizeChannelProvider(name: string): string | null {
  const lower = name.trim().toLowerCase();
  if (!lower) return null;
  if (
    lower === "x" ||
    lower === "twitter" ||
    lower === "x/twitter" ||
    lower.startsWith("x (") ||
    lower.includes("twitter")
  )
    return "x";
  if (lower.includes("linkedin")) return "linkedin";
  if (lower.includes("instagram") || lower === "ig") return "instagram";
  if (lower.includes("facebook") || lower === "fb") return "facebook";
  if (lower.includes("youtube") || lower === "yt") return "youtube";
  if (lower.includes("tiktok")) return "tiktok";
  return null;
}

/**
 * Parses Brand Brain follower shorthand like "511K", "1.2M", "12,400", or "~4.5k followers".
 * Rejects ranges (e.g. "100-500") and non-numeric strings.
 */
export function parseFollowerShorthand(
  raw: string | null | undefined,
): number | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw
    .trim()
    .replace(/^(?:~\s*|(?:about|approx\.?|approximately|over|around)\s+)/i, "")
    .replace(/\s*(?:followers?|subscribers?|fans?|connections?)\b.*$/i, "")
    .trim();
  if (!cleaned || /[-–—]|\bto\b/i.test(cleaned)) return null;
  const match = /^(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*([kmb])?\+?$/i.exec(
    cleaned,
  );
  if (!match) return null;
  const numeric = Number(match[1]!.replaceAll(",", ""));
  if (!Number.isFinite(numeric) || numeric < 0) return null;
  const suffix = match[2]?.toLowerCase();
  const multiplier =
    suffix === "b"
      ? 1_000_000_000
      : suffix === "m"
        ? 1_000_000
        : suffix === "k"
          ? 1_000
          : 1;
  const result = Math.round(numeric * multiplier);
  return Number.isSafeInteger(result) && result >= 0 ? result : null;
}

/** Extracts the follower/subscriber count from a SocialPerformanceSnapshot.metrics array. */
export function extractFollowerCount(metrics: unknown): number | null {
  if (!Array.isArray(metrics)) return null;
  const byKey = new Map<string, number>();
  for (const item of metrics) {
    if (!item || typeof item !== "object") continue;
    const key = "key" in item && typeof item.key === "string" ? item.key : null;
    const val =
      "value" in item && typeof item.value === "number" ? item.value : null;
    const count = nonNegativeInt(val);
    if (key && count !== null) byKey.set(key, count);
  }
  for (const key of FOLLOWER_METRIC_KEYS) {
    const value = byKey.get(key);
    if (value !== undefined) return value;
  }
  return null;
}

function extractConnectionFollowerCount(statistics: unknown): number | null {
  const parsed = socialAccountStatisticsSchema.safeParse(statistics);
  if (!parsed.success) return null;
  return extractFollowerCount(parsed.data.metrics);
}

function postTitle(row: ResultsPostRow): string {
  const planning = parseSocialPostPlanning(row.planning);
  const fromPlan =
    planning?.title?.trim() ??
    (row.planning &&
    typeof row.planning === "object" &&
    "title" in row.planning &&
    typeof (row.planning as { title?: unknown }).title === "string"
      ? (row.planning as { title: string }).title.trim()
      : "");
  if (fromPlan) return fromPlan;
  const firstLine =
    row.text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? "";
  if (firstLine.length <= 80) return firstLine || "Published post";
  return `${firstLine.slice(0, 77).trimEnd()}...`;
}

function extractMetricsCounters(metrics: SocialPostMetrics): {
  measured: boolean;
  views: number | null;
  reactions: number | null;
  clicks: number | null;
} {
  const impressions = nonNegativeInt(metrics.impressions);
  const videoViews = nonNegativeInt(metrics.views);
  const likes = nonNegativeInt(metrics.likes);
  const comments = nonNegativeInt(metrics.comments);
  const shares = nonNegativeInt(metrics.shares);
  const saves = nonNegativeInt(metrics.saves);
  const clicks = nonNegativeInt(metrics.clicks);

  const hasAny =
    impressions !== null ||
    videoViews !== null ||
    likes !== null ||
    comments !== null ||
    shares !== null ||
    saves !== null ||
    clicks !== null;

  if (!hasAny) {
    return { measured: false, views: null, reactions: null, clicks: null };
  }

  // Prefer impressions when present, else views (avoid double counting on video posts).
  const views = impressions ?? videoViews;
  const reactions = [likes, comments, shares, saves].every(
    (value) => value === null,
  )
    ? null
    : (likes ?? 0) + (comments ?? 0) + (shares ?? 0) + (saves ?? 0);
  return { measured: true, views, reactions, clicks };
}

function extractStats(raw: unknown): {
  measured: boolean;
  views: number | null;
  reactions: number | null;
  clicks: number | null;
} {
  const parsed = socialPostStatisticsSchema.safeParse(raw);
  if (!parsed.success || parsed.data.error !== null) {
    return { measured: false, views: null, reactions: null, clicks: null };
  }
  return extractMetricsCounters(parsed.data.metrics);
}

function extractAccountPostStats(raw: unknown): {
  measured: boolean;
  views: number | null;
  reactions: number | null;
  clicks: number | null;
} {
  const parsed = socialPostMetricsSchema.safeParse(raw);
  if (!parsed.success) {
    return { measured: false, views: null, reactions: null, clicks: null };
  }
  return extractMetricsCounters(parsed.data);
}

function mergeMetricValue(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

interface NormalizedSeriesPost {
  date: string;
  measured: boolean;
  views: number | null;
  reactions: number | null;
  clicks: number | null;
}

function summarizePeriod(posts: readonly NormalizedSeriesPost[], days: number) {
  const weeks = days / 7;
  let viewsSum = 0;
  let viewsCount = 0;
  let reactionsSum = 0;
  let reactionsCount = 0;
  let clicksSum = 0;
  let hasClicks = false;

  for (const post of posts) {
    if (post.views !== null) {
      viewsSum += post.views;
      viewsCount += 1;
    }
    if (post.reactions !== null) {
      reactionsSum += post.reactions;
      reactionsCount += 1;
    }
    if (post.clicks !== null) {
      clicksSum += post.clicks;
      hasClicks = true;
    }
  }

  return {
    days,
    postsPerWeek: weeks > 0 ? round1(posts.length / weeks) : 0,
    avgViewsPerPost: viewsCount > 0 ? Math.round(viewsSum / viewsCount) : null,
    avgReactionsPerPost:
      reactionsCount > 0 ? Math.round(reactionsSum / reactionsCount) : null,
    clicksPerWeek: hasClicks && weeks > 0 ? round1(clicksSum / weeks) : null,
  };
}

function computeSeriesFollowersAndBeforeAfter(input: {
  days: ResultsWindowDays;
  now: Date;
  cmoStartedAt: Date | null;
  accountPosts: readonly ResultsAccountPostRow[];
  socialPosts: readonly ResultsPostRow[];
  connections: readonly ResultsConnectionRow[];
  snapshots: readonly ResultsSnapshotRow[];
  brandBrain: StoredBrandBrainBody | null;
  brandBrainObservedAt: Date | null;
}): Pick<CmoResults, "cmoStartedAt" | "series" | "followers" | "beforeAfter"> {
  const todayKey = utcDateKey(input.now);
  const startKey = addUtcDays(todayKey, -(input.days - 1));
  const dateKeys: string[] = [];
  for (let offset = 0; offset < input.days; offset += 1) {
    dateKeys.push(addUtcDays(startKey, offset));
  }

  // Deduplicate SocialAccountPost rows with PUBLISHED SocialPost rows.
  const dedupedPosts = new Map<string, NormalizedSeriesPost>();
  const providerExternalToKey = new Map<string, string>();

  for (const row of input.accountPosts) {
    if (row.postKind === "repost" || !row.publishedAt) continue;
    const date = utcDateKey(row.publishedAt);
    if (date < startKey || date > todayKey) continue;
    const stats = extractAccountPostStats(row.metrics);
    const key = `${row.connectionId}:${row.externalId}`;
    dedupedPosts.set(key, {
      date,
      measured: stats.measured,
      views: stats.views,
      reactions: stats.reactions,
      clicks: stats.clicks,
    });
    providerExternalToKey.set(
      `${row.provider.toLowerCase()}:${row.externalId}`,
      key,
    );
  }

  for (const row of input.socialPosts) {
    if (!row.publishedAt) continue;
    const date = utcDateKey(row.publishedAt);
    if (date < startKey || date > todayKey) continue;
    const stats = extractStats(row.statistics);
    const matchedKey =
      row.publishedExternalId != null
        ? ((row.socialConnectionId &&
          dedupedPosts.has(
            `${row.socialConnectionId}:${row.publishedExternalId}`,
          )
            ? `${row.socialConnectionId}:${row.publishedExternalId}`
            : providerExternalToKey.get(
                `${row.provider.toLowerCase()}:${row.publishedExternalId}`,
              )) ?? null)
        : null;
    if (matchedKey) {
      const existing = dedupedPosts.get(matchedKey)!;
      dedupedPosts.set(matchedKey, {
        date: existing.date,
        measured: existing.measured || stats.measured,
        views: mergeMetricValue(existing.views, stats.views),
        reactions: mergeMetricValue(existing.reactions, stats.reactions),
        clicks: mergeMetricValue(existing.clicks, stats.clicks),
      });
    } else {
      dedupedPosts.set(`social:${row.id}`, {
        date,
        measured: stats.measured,
        views: stats.views,
        reactions: stats.reactions,
        clicks: stats.clicks,
      });
    }
  }

  const normalizedPosts = [...dedupedPosts.values()];
  const postsByDate = new Map<string, NormalizedSeriesPost[]>();
  for (const post of normalizedPosts) {
    const bucket = postsByDate.get(post.date);
    if (bucket) bucket.push(post);
    else postsByDate.set(post.date, [post]);
  }

  // Group observed follower snapshots per connection, sorted ascending by UTC date.
  const snapshotsByConnection = new Map<
    string,
    Array<{ date: string; followers: number }>
  >();
  for (const snap of input.snapshots) {
    const followers = extractFollowerCount(snap.metrics);
    if (followers === null) continue;
    const date = utcDateKey(snap.date);
    const list = snapshotsByConnection.get(snap.connectionId);
    if (list) list.push({ date, followers });
    else snapshotsByConnection.set(snap.connectionId, [{ date, followers }]);
  }
  for (const list of snapshotsByConnection.values()) {
    list.sort((a, b) => a.date.localeCompare(b.date));
  }

  // Forward-fill each connection with observed snapshots from its first observed
  // date through maxObservedDate (latest snapshot across active connections,
  // capped at todayKey) so staggered daily syncs across channels do not cause a
  // false drop on the latest point while still never fabricating future dates.
  let maxObservedDate: string | null = null;
  for (const list of snapshotsByConnection.values()) {
    const last = list.at(-1)?.date;
    if (last && (maxObservedDate === null || last > maxObservedDate)) {
      maxObservedDate = last;
    }
  }
  const forwardFillEnd =
    maxObservedDate !== null && maxObservedDate < todayKey
      ? maxObservedDate
      : todayKey;

  const followerTotalByDate = new Map<string, number>();
  for (const list of snapshotsByConnection.values()) {
    if (list.length === 0) continue;
    const firstDate = list[0]!.date;
    let pointer = 0;
    for (const day of dateKeys) {
      if (day < firstDate || day > forwardFillEnd) continue;
      while (pointer + 1 < list.length && list[pointer + 1]!.date <= day) {
        pointer += 1;
      }
      const value = list[pointer]!.followers;
      followerTotalByDate.set(day, (followerTotalByDate.get(day) ?? 0) + value);
    }
  }

  const series = dateKeys.map((date) => {
    const dayPosts = postsByDate.get(date) ?? [];
    let views: number | null = null;
    let reactions: number | null = null;
    let clicks: number | null = null;
    for (const post of dayPosts) {
      if (post.views !== null) views = (views ?? 0) + post.views;
      if (post.reactions !== null)
        reactions = (reactions ?? 0) + post.reactions;
      if (post.clicks !== null) clicks = (clicks ?? 0) + post.clicks;
    }
    return {
      date,
      posts: dayPosts.length,
      views,
      reactions,
      clicks,
      followers: followerTotalByDate.get(date) ?? null,
    };
  });

  // Followers summary: current, delta, baseline (snapshots before cmoStartedAt or BrandBrain), byNetwork.
  const cutoffKey = input.cmoStartedAt ? utcDateKey(input.cmoStartedAt) : null;
  const networkFollowers = new Map<
    string,
    { provider: string; current: number | null; delta: number | null }
  >();
  let snapshotBaselineTotal = 0;
  let snapshotBaselineDate: string | null = null;
  let snapshotBaselineCount = 0;
  let measuredConnectionCount = 0;

  for (const conn of input.connections) {
    const provider = conn.provider.toLowerCase();
    const list = snapshotsByConnection.get(conn.id) ?? [];
    const latestSnap = list.at(-1) ?? null;
    const currentVal =
      latestSnap?.followers ?? extractConnectionFollowerCount(conn.statistics);
    if (currentVal !== null) {
      measuredConnectionCount += 1;
    }

    let baselineSnap: { date: string; followers: number } | null = null;
    if (cutoffKey) {
      for (const snap of list) {
        if (snap.date <= cutoffKey) baselineSnap = snap;
        else break;
      }
      if (baselineSnap) {
        snapshotBaselineTotal += baselineSnap.followers;
        snapshotBaselineCount += 1;
        if (
          snapshotBaselineDate === null ||
          baselineSnap.date > snapshotBaselineDate
        ) {
          snapshotBaselineDate = baselineSnap.date;
        }
      }
    }

    let deltaVal: number | null = null;
    if (currentVal !== null) {
      const referenceSnap =
        baselineSnap && (!latestSnap || baselineSnap.date < latestSnap.date)
          ? baselineSnap
          : (list.find(
              (snap) =>
                snap.date >= startKey &&
                latestSnap !== null &&
                snap.date < latestSnap.date,
            ) ?? null);
      if (referenceSnap) {
        deltaVal = currentVal - referenceSnap.followers;
      }
    }

    const existing = networkFollowers.get(provider);
    if (existing) {
      networkFollowers.set(provider, {
        provider,
        current:
          currentVal !== null
            ? (existing.current ?? 0) + currentVal
            : existing.current,
        delta:
          deltaVal !== null ? (existing.delta ?? 0) + deltaVal : existing.delta,
      });
    } else {
      networkFollowers.set(provider, {
        provider,
        current: currentVal,
        delta: deltaVal,
      });
    }
  }

  const byNetwork = [...networkFollowers.values()].sort(
    (a, b) =>
      (b.current ?? -1) - (a.current ?? -1) ||
      a.provider.localeCompare(b.provider),
  );

  const currentFollowers = byNetwork.some((entry) => entry.current !== null)
    ? byNetwork.reduce((sum, entry) => sum + (entry.current ?? 0), 0)
    : null;

  let baseline: NonNullable<CmoResults["followers"]>["baseline"] = null;
  let baselineCoversCurrent = false;

  if (snapshotBaselineCount > 0 && snapshotBaselineDate) {
    baseline = {
      total: snapshotBaselineTotal,
      observedAt: `${snapshotBaselineDate}T00:00:00.000Z`,
      basis: "measured",
    };
    baselineCoversCurrent =
      measuredConnectionCount > 0 &&
      snapshotBaselineCount === measuredConnectionCount;
  } else {
    const brainChannels = input.brandBrain?.marketingToday?.channels ?? [];
    const parsedBrainChannels = brainChannels.flatMap((channel) => {
      if (channel.basis === "unknown") return [];
      const count = parseFollowerShorthand(channel.followers);
      if (count === null) return [];
      return [
        {
          provider: normalizeChannelProvider(channel.name),
          count,
          basis: channel.basis,
        },
      ];
    });
    if (parsedBrainChannels.length > 0) {
      const connectedProviders = new Set(
        input.connections.map((conn) => conn.provider.toLowerCase()),
      );
      const matched =
        connectedProviders.size > 0
          ? parsedBrainChannels.filter(
              (entry) =>
                entry.provider !== null &&
                connectedProviders.has(entry.provider),
            )
          : [];
      const chosen = matched.length > 0 ? matched : parsedBrainChannels;
      const allMeasured = chosen.every((entry) => entry.basis === "measured");
      baseline = {
        total: chosen.reduce((sum, entry) => sum + entry.count, 0),
        observedAt: (input.brandBrainObservedAt ?? input.now).toISOString(),
        basis: allMeasured ? "measured" : "estimated",
      };
      baselineCoversCurrent =
        matched.length > 0 && matched.length === connectedProviders.size;
    }
  }

  let followerDelta: number | null = null;
  if (currentFollowers !== null && baseline !== null && baselineCoversCurrent) {
    followerDelta = currentFollowers - baseline.total;
  } else if (byNetwork.some((entry) => entry.delta !== null)) {
    followerDelta = byNetwork.reduce(
      (sum, entry) => sum + (entry.delta ?? 0),
      0,
    );
  }

  // Before vs After summary (only when both sides have measured posts).
  let beforeAfter: CmoResults["beforeAfter"] = null;
  if (cutoffKey) {
    const beforeDays = dateKeys.filter((date) => date < cutoffKey).length;
    const afterDays = dateKeys.filter((date) => date >= cutoffKey).length;
    if (beforeDays > 0 && afterDays > 0) {
      const beforePosts = normalizedPosts.filter(
        (post) => post.date < cutoffKey,
      );
      const afterPosts = normalizedPosts.filter(
        (post) => post.date >= cutoffKey,
      );
      const hasBeforeMeasured = beforePosts.some((post) => post.measured);
      const hasAfterMeasured = afterPosts.some((post) => post.measured);
      if (hasBeforeMeasured && hasAfterMeasured) {
        beforeAfter = {
          before: summarizePeriod(beforePosts, beforeDays),
          after: summarizePeriod(afterPosts, afterDays),
        };
      }
    }
  }

  return {
    cmoStartedAt: input.cmoStartedAt ? input.cmoStartedAt.toISOString() : null,
    series,
    followers: {
      current: currentFollowers,
      delta: followerDelta,
      baseline,
      byNetwork,
    },
    beforeAfter,
  };
}

/** Pure 28-day results aggregator + optional 30d/90d daily trend series and before/after summary. */
export function computeCmoResults(input: {
  posts: readonly ResultsPostRow[];
  searchConsole: ResultsSearchConsoleSnapshot | null;
  outcomes?: ReadonlyMap<string, PostOutcomes>;
  days?: ResultsWindowDays;
  now?: Date;
  cmoStartedAt?: Date | null;
  accountPosts?: readonly ResultsAccountPostRow[];
  publishedPostsForSeries?: readonly ResultsPostRow[];
  connections?: readonly ResultsConnectionRow[];
  snapshots?: readonly ResultsSnapshotRow[];
  brandBrain?: StoredBrandBrainBody | null;
  brandBrainObservedAt?: Date | null;
}): CmoResults {
  let measuredPosts = 0;
  let totalViews: number | null = null;
  let totalReactions: number | null = null;
  let totalClicks: number | null = null;

  const networkMap = new Map<
    string,
    {
      provider: string;
      publishedPosts: number;
      measuredPosts: number;
      views: number | null;
      reactions: number | null;
      clicks: number | null;
    }
  >();

  const candidates: Array<
    PostOutcomes & {
      id: string;
      provider: string;
      title: string;
      publishedAt: Date;
      views: number | null;
      reactions: number | null;
      clicks: number | null;
    }
  > = [];

  for (const row of input.posts) {
    const provider = row.provider.toLowerCase();
    const bucket = networkMap.get(provider) ?? {
      provider,
      publishedPosts: 0,
      measuredPosts: 0,
      views: null,
      reactions: null,
      clicks: null,
    };
    bucket.publishedPosts += 1;

    const stats = extractStats(row.statistics);
    const outcomes = input.outcomes?.get(row.id) ?? {};
    if (
      stats.measured ||
      hasConversion(outcomes) ||
      outcomes.sessions !== undefined
    ) {
      measuredPosts += 1;
      if (stats.views !== null) totalViews = (totalViews ?? 0) + stats.views;
      if (stats.reactions !== null)
        totalReactions = (totalReactions ?? 0) + stats.reactions;
      if (stats.clicks !== null) {
        totalClicks = (totalClicks ?? 0) + stats.clicks;
      }

      bucket.measuredPosts += 1;
      if (stats.views !== null)
        bucket.views = (bucket.views ?? 0) + stats.views;
      if (stats.reactions !== null)
        bucket.reactions = (bucket.reactions ?? 0) + stats.reactions;
      if (stats.clicks !== null) {
        bucket.clicks = (bucket.clicks ?? 0) + stats.clicks;
      }

      if (
        row.publishedAt &&
        ((stats.views ?? 0) > 0 ||
          (stats.reactions ?? 0) > 0 ||
          stats.clicks !== null ||
          hasConversion(outcomes) ||
          outcomes.sessions)
      ) {
        candidates.push({
          ...outcomes,
          id: row.id,
          provider,
          title: postTitle(row),
          publishedAt: row.publishedAt,
          views: stats.views,
          reactions: stats.reactions,
          clicks: stats.clicks,
        });
      }
    }
    networkMap.set(provider, bucket);
  }

  const byNetwork = [...networkMap.values()].sort(
    (a, b) =>
      (b.views ?? 0) - (a.views ?? 0) ||
      (b.reactions ?? 0) - (a.reactions ?? 0) ||
      b.publishedPosts - a.publishedPosts ||
      a.provider.localeCompare(b.provider),
  );

  const posts = candidates
    .sort(
      (a, b) =>
        compareDemand(a, b) ||
        (b.reactions ?? 0) - (a.reactions ?? 0) ||
        (b.views ?? 0) - (a.views ?? 0) ||
        b.publishedAt.getTime() - a.publishedAt.getTime(),
    )
    .map((post) => ({
      ...post,
      publishedAt: post.publishedAt.toISOString(),
    }));

  const gsc = input.searchConsole;
  const search = gsc
    ? {
        from: gsc.payload.from,
        to: gsc.payload.to,
        clicks: Math.max(0, Math.round(gsc.payload.totals.clicks)),
        views: Math.max(0, Math.round(gsc.payload.totals.impressions)),
        previousClicks:
          gsc.payload.previousTotals != null
            ? Math.max(0, Math.round(gsc.payload.previousTotals.clicks))
            : null,
        previousViews:
          gsc.payload.previousTotals != null
            ? Math.max(0, Math.round(gsc.payload.previousTotals.impressions))
            : null,
        observedAt: gsc.observedAt.toISOString(),
      }
    : null;

  const seriesAnalytics = computeSeriesFollowersAndBeforeAfter({
    days: input.days ?? DEFAULT_SERIES_DAYS,
    now: input.now ?? new Date(),
    cmoStartedAt: input.cmoStartedAt ?? null,
    accountPosts: input.accountPosts ?? [],
    socialPosts: input.publishedPostsForSeries ?? input.posts,
    connections: input.connections ?? [],
    snapshots: input.snapshots ?? [],
    brandBrain: input.brandBrain ?? null,
    brandBrainObservedAt: input.brandBrainObservedAt ?? null,
  });

  return {
    windowDays: RESULTS_WINDOW_DAYS,
    social: {
      publishedPosts: input.posts.length,
      measuredPosts,
      totalViews,
      totalReactions,
      totalClicks,
      byNetwork,
      topPosts: posts.slice(0, TOP_POSTS_LIMIT),
      ...(posts.length > TOP_POSTS_LIMIT ? { posts } : {}),
    },
    search,
    ...seriesAnalytics,
  };
}

/**
 * Loads the last 28 days of published social post stats, cached Search Console
 * totals, and the 30/90-day daily trend series + follower progression for CMO's Results page.
 */
export async function getCmoResults(
  input: CusoTarget,
  now: Date = new Date(),
  options: { days?: ResultsWindowDays; interactive?: boolean } = {},
): Promise<CmoResults> {
  const cuso = await requireCuso(input);
  const days = options.days ?? DEFAULT_SERIES_DAYS;
  const window28Start = new Date(now.getTime() - RESULTS_WINDOW_DAYS * DAY_MS);
  const seriesStartKey = addUtcDays(utcDateKey(now), -(days - 1));
  const seriesStart = new Date(`${seriesStartKey}T00:00:00.000Z`);
  const postQueryStart =
    seriesStart.getTime() < window28Start.getTime()
      ? seriesStart
      : window28Start;

  const [
    publishedPosts,
    earliestPublished,
    approvedStrategy,
    restartAt,
    connections,
    searchConsole,
    seoOutcomes,
  ] = await Promise.all([
    prisma.socialPost.findMany({
      where: {
        projectId: cuso.projectId,
        status: "PUBLISHED",
        publishedAt: { gte: postQueryStart },
      },
      orderBy: [{ publishedAt: "desc" }, { id: "desc" }],
      take: PUBLISHED_TAKE,
      select: {
        id: true,
        provider: true,
        text: true,
        firstComment: true,
        createdAt: true,
        project: { select: { websiteUrl: true } },
        threadParts: { orderBy: { position: "asc" }, select: { text: true } },
        publishedAt: true,
        socialConnectionId: true,
        publishedExternalId: true,
        statistics: true,
        planning: true,
      },
    }),
    prisma.socialPost.findFirst({
      where: {
        projectId: cuso.projectId,
        status: "PUBLISHED",
        publishedAt: { not: null },
      },
      orderBy: { publishedAt: "asc" },
      select: { publishedAt: true },
    }),
    prisma.marketingStrategy.findFirst({
      where: {
        projectId: cuso.projectId,
        approvedAt: { not: null },
      },
      orderBy: { approvedAt: "desc" },
      select: { approvedAt: true },
    }),
    lastCmoAdminRestartAt(cuso.sokoBotId),
    prisma.projectSocialConnection.findMany({
      where: {
        projectId: cuso.projectId,
        status: "active",
      },
      select: {
        id: true,
        provider: true,
        statistics: true,
      },
    }),
    storedSearchConsole(cuso.projectId),
    cmoSeoOutcomes(cuso),
  ]);

  const posts28d = publishedPosts.filter(
    (post) =>
      post.publishedAt !== null &&
      post.publishedAt.getTime() >= window28Start.getTime(),
  );
  const connectionIds = connections.map((conn) => conn.id);
  const providerByConnectionId = new Map(
    connections.map((conn) => [conn.id, conn.provider]),
  );

  const [hiredAt, rawAccountPosts, snapshots, outcomes, measured] =
    await Promise.all([
      cmoHiredAt(
        cuso.sokoBotId,
        approvedStrategy?.approvedAt ?? null,
        restartAt,
      ),
      connectionIds.length > 0
        ? prisma.socialAccountPost.findMany({
            where: {
              connectionId: { in: connectionIds },
              postKind: { not: "repost" },
              publishedAt: { gte: seriesStart },
            },
            orderBy: [{ publishedAt: "desc" }, { id: "desc" }],
            take: ACCOUNT_POSTS_TAKE,
            select: {
              connectionId: true,
              externalId: true,
              postKind: true,
              publishedAt: true,
              metrics: true,
            },
          })
        : Promise.resolve([]),
      connectionIds.length > 0
        ? prisma.socialPerformanceSnapshot.findMany({
            where: {
              connectionId: { in: connectionIds },
            },
            orderBy: [{ date: "asc" }],
            select: {
              connectionId: true,
              date: true,
              metrics: true,
            },
          })
        : Promise.resolve([]),
      loadPostOutcomes(cuso.sokoBotId, posts28d, window28Start, now),
      options.interactive
        ? withDeadline(
            organicOutcomes(
              cuso,
              input.userId,
              seoOutcomes,
              now,
              AbortSignal.timeout(ANALYTICS_TIMEOUT_MS),
            ),
            ANALYTICS_TIMEOUT_MS,
            "Analytics read timed out",
          ).catch(() => seoOutcomes)
        : seoOutcomes,
    ]);

  const accountPosts: ResultsAccountPostRow[] = rawAccountPosts.map((row) => ({
    ...row,
    provider: providerByConnectionId.get(row.connectionId) ?? "x",
  }));

  const cmoStartedAt = hiredAt ?? earliestPublished?.publishedAt ?? null;
  const brandBrain = parseBrandBrain(cuso.brandBrain);

  return {
    seoOutcomes: measured,
    ...computeCmoResults({
      posts: posts28d,
      searchConsole,
      outcomes,
      days,
      now,
      cmoStartedAt,
      accountPosts,
      publishedPostsForSeries: publishedPosts,
      connections,
      snapshots,
      brandBrain,
      brandBrainObservedAt: cuso.brandBrainUpdatedAt ?? cuso.createdAt,
    }),
  };
}
