import { z } from "zod";
import prisma from "@/lib/db/prisma";
import type { CmoResults } from "@/schemas/cmo.schema";
import { socialPostStatisticsSchema } from "@/schemas/social-post-statistics.schema";
import { type CusoTarget, requireCuso } from "@/services/cmo-cuso.service";
import { storedSearchConsole } from "@/services/cmo-seo-research.service";
import { parseSocialPostPlanning } from "@/services/marketing-strategy.service";

const RESULTS_WINDOW_DAYS = 28;
const DAY_MS = 86_400_000;
const PUBLISHED_TAKE = 500;
const TOP_POSTS_LIMIT = 3;

const optionalClicksSchema = z
  .object({
    metrics: z
      .object({
        clicks: z.number().int().min(0).nullable().optional(),
      })
      .optional(),
  })
  .passthrough();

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
  views: number;
  reactions: number;
  clicks: number | null;
} {
  const parsed = socialPostStatisticsSchema.safeParse(raw);
  if (!parsed.success || parsed.data.error !== null) {
    return { measured: false, views: 0, reactions: 0, clicks: null };
  }
  const { metrics } = parsed.data;
  const impressions = nonNegativeInt(metrics.impressions);
  const videoViews = nonNegativeInt(metrics.views);
  const likes = nonNegativeInt(metrics.likes);
  const comments = nonNegativeInt(metrics.comments);
  const shares = nonNegativeInt(metrics.shares);
  const saves = nonNegativeInt(metrics.saves);
  const clicksParsed = optionalClicksSchema.safeParse(raw);
  const clicks = clicksParsed.success
    ? nonNegativeInt(clicksParsed.data.metrics?.clicks)
    : null;

  const hasAny =
    impressions !== null ||
    videoViews !== null ||
    likes !== null ||
    comments !== null ||
    shares !== null ||
    saves !== null ||
    clicks !== null;

  if (!hasAny) {
    return { measured: false, views: 0, reactions: 0, clicks: null };
  }

  // Prefer impressions when present, else views (avoid double counting on video posts).
  const views = impressions ?? videoViews ?? 0;
  const reactions =
    (likes ?? 0) + (comments ?? 0) + (shares ?? 0) + (saves ?? 0);
  return { measured: true, views, reactions, clicks };
}

/** Pure 28-day results aggregator for social post stats + cached Search Console totals. */
export function computeCmoResults(input: {
  posts: readonly ResultsPostRow[];
  searchConsole: ResultsSearchConsoleSnapshot | null;
}): CmoResults {
  let measuredPosts = 0;
  let totalViews = 0;
  let totalReactions = 0;
  let totalClicks: number | null = null;

  const networkMap = new Map<
    string,
    {
      provider: string;
      publishedPosts: number;
      measuredPosts: number;
      views: number;
      reactions: number;
      clicks: number | null;
    }
  >();

  const candidates: Array<{
    id: string;
    provider: string;
    title: string;
    publishedAt: Date;
    views: number;
    reactions: number;
    clicks: number | null;
  }> = [];

  for (const row of input.posts) {
    const provider = row.provider.toLowerCase();
    const bucket = networkMap.get(provider) ?? {
      provider,
      publishedPosts: 0,
      measuredPosts: 0,
      views: 0,
      reactions: 0,
      clicks: null,
    };
    bucket.publishedPosts += 1;

    const stats = extractStats(row.statistics);
    if (stats.measured) {
      measuredPosts += 1;
      totalViews += stats.views;
      totalReactions += stats.reactions;
      if (stats.clicks !== null) {
        totalClicks = (totalClicks ?? 0) + stats.clicks;
      }

      bucket.measuredPosts += 1;
      bucket.views += stats.views;
      bucket.reactions += stats.reactions;
      if (stats.clicks !== null) {
        bucket.clicks = (bucket.clicks ?? 0) + stats.clicks;
      }

      if (row.publishedAt && (stats.views > 0 || stats.reactions > 0)) {
        candidates.push({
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
      b.views - a.views ||
      b.reactions - a.reactions ||
      b.publishedPosts - a.publishedPosts ||
      a.provider.localeCompare(b.provider),
  );

  const topPosts = candidates
    .sort(
      (a, b) =>
        b.views - a.views ||
        b.reactions - a.reactions ||
        b.publishedAt.getTime() - a.publishedAt.getTime(),
    )
    .slice(0, TOP_POSTS_LIMIT)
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
      topPosts,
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
        publishedAt: true,
        statistics: true,
        planning: true,
      },
    }),
    storedSearchConsole(cuso.projectId),
  ]);

  return computeCmoResults({ posts, searchConsole });
}
