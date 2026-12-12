import prisma from "@/lib/db/prisma";
import type { CmoResults } from "@/schemas/cmo.schema";
import { socialPostStatisticsSchema } from "@/schemas/social-post-statistics.schema";
import { type CusoTarget, requireCuso } from "@/services/cmo-cuso.service";
import { storedSearchConsole } from "@/services/cmo-seo-research.service";
import { parseSocialPostPlanning } from "@/services/marketing-strategy.service";
import {
  compareDemand,
  hasConversion,
  loadPostOutcomes,
  type PostOutcomes,
} from "./cmo-outcomes";

const RESULTS_WINDOW_DAYS = 28;
const DAY_MS = 86_400_000;
const PUBLISHED_TAKE = 500;
const TOP_POSTS_LIMIT = 3;

export interface ResultsPostRow {
  id: string;
  provider: string;
  text: string;
  publishedAt: Date | null;
  statistics: unknown;
  planning: unknown;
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
  const { metrics } = parsed.data;
  const impressions = nonNegativeInt(metrics.impressions);
  const videoViews = nonNegativeInt(metrics.views);
  const likes = nonNegativeInt(metrics.likes);
  const comments = nonNegativeInt(metrics.comments);
  const shares = nonNegativeInt(metrics.shares);
  const saves = nonNegativeInt(metrics.saves);
  const clicks = metrics.clicks ?? null;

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

/** Pure 28-day results aggregator for social post stats + cached Search Console totals. */
export function computeCmoResults(input: {
  posts: readonly ResultsPostRow[];
  searchConsole: ResultsSearchConsoleSnapshot | null;
  outcomes?: ReadonlyMap<string, PostOutcomes>;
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
  };
}

/**
 * Loads the last 28 days of published social post stats and cached Search
 * Console totals for CMO's Results page without slowing down `getCmoOverview`.
 */
export async function getCmoResults(
  input: CusoTarget,
  now: Date = new Date(),
): Promise<CmoResults> {
  const cuso = await requireCuso(input);
  const windowStart = new Date(now.getTime() - RESULTS_WINDOW_DAYS * DAY_MS);

  const [posts, searchConsole] = await Promise.all([
    prisma.socialPost.findMany({
      where: {
        projectId: cuso.projectId,
        status: "PUBLISHED",
        publishedAt: { gte: windowStart },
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
        statistics: true,
        planning: true,
      },
    }),
    storedSearchConsole(cuso.projectId),
  ]);

  const outcomes = await loadPostOutcomes(
    cuso.sokoBotId,
    posts,
    windowStart,
    now,
  );
  return computeCmoResults({ posts, searchConsole, outcomes });
}
