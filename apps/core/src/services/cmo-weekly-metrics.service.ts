import type { Prisma } from "@sokosumi/database";
import type {
  CMO_WEEKLY_VERDICTS,
  CmoWeeklyExperiment,
  MarketingStrategyPlan,
} from "@sokosumi/soko-bot";
import { z } from "zod";
import prisma from "@/lib/db/prisma";
import { socialPostStatisticsSchema } from "@/schemas/social-post-statistics.schema";
import {
  type CmoUpdateRecord,
  listCmoReports,
} from "@/services/cmo-reports.service";
import { parseSocialPostPlanning } from "@/services/marketing-strategy.service";

const DAY_MS = 86_400_000;

export const WEEKLY_REVIEW_DAYS = 7;
export const BASELINE_WINDOW_DAYS = 28;
export const MIN_CHANNEL_SAMPLE_POSTS = 10;
export const MIN_CHANNEL_WEEKLY_IMPRESSIONS = 500;
export const MIN_SEGMENT_POSTS = 3;
export const MIN_ZERO_CLICK_POSTS = 3;

const HIGH_REACH_RATIO = 1.3;
const LOW_ER_RATIO = 0.5;
const LOW_REACH_RATIO = 0.7;
const HIGH_ER_RATIO = 1.5;
const WINNING_SEGMENT_RATIO = 1.8;
const UNDERPERFORMING_SEGMENT_RATIO = 0.5;

const REPORT_FETCH_LIMIT = 30;
const DEFAULT_LEDGER_LIMIT = 6;

export type WeeklySampleStatus = "sufficient" | "insufficient_sample";
export type WeeklyRecommendedVerdict = (typeof CMO_WEEKLY_VERDICTS)[number];
export type WeeklyBaselineSource = "prior_28d" | "combined_window" | "none";

export type WeeklyDiagnosticSignalCode =
  | "high_reach_low_er"
  | "low_reach_high_er"
  | "winning_segment"
  | "underperforming_segment"
  | "high_er_zero_clicks"
  | "publishing_failures";

export interface WeeklyMetricPostInput {
  id: string;
  provider: string;
  status: string;
  publishedAt: Date | null;
  scheduledAt: Date | null;
  text: string;
  impressions: number | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  clicks: number | null;
  hasStats: boolean;
  statsError: string | null;
  format: string | null;
  pillar: string | null;
  stage: string | null;
}

export interface PriorWeeklyExperiment {
  reportId: string;
  date: string;
  verdict: WeeklyRecommendedVerdict | null;
  experiment: CmoWeeklyExperiment;
}

export interface WeeklyExperimentLedgerEntry {
  reportId: string;
  date: string;
  verdict: WeeklyRecommendedVerdict | null;
  experiment: CmoWeeklyExperiment;
  learnings: string[];
}

export interface WeeklySegmentRollup {
  key: string;
  postCount: number;
  weekPostCount: number;
  medianImpressions: number | null;
  medianEngagementRate: number | null;
  erRatioToChannelMedian: number | null;
  postIds: string[];
}

export interface WeeklyChannelRollup {
  provider: string;
  publishedWeekCount: number;
  publishedBaselineCount: number;
  publishedTotalCount: number;
  measuredWeekCount: number;
  totalWeekImpressions: number;
  failedOrMissedCount: number;
  missingStatsCount: number;
  baselineSource: WeeklyBaselineSource;
  baselineMedianImpressions: number | null;
  baselineMedianEngagementRate: number | null;
  weekMedianImpressions: number | null;
  weekMedianEngagementRate: number | null;
  sampleStatus: WeeklySampleStatus;
  sampleGuardReasons: string[];
  byFormat: WeeklySegmentRollup[];
  byPillar: WeeklySegmentRollup[];
  byStage: WeeklySegmentRollup[];
}

export interface WeeklyDiagnosticSignal {
  code: WeeklyDiagnosticSignalCode;
  channel: string;
  dimension?: "pillar" | "format";
  segment?: string;
  postIds: string[];
  metrics: Record<string, number>;
  action: string;
}

export interface WeeklyPostHighlight {
  postId: string;
  provider: string;
  hook: string;
  impressions: number;
  engagements: number | null;
  engagementRate: number | null;
  clicks: number | null;
  format: string | null;
  pillar: string | null;
  stage: string | null;
}

export interface WeeklyPerformanceRollup {
  weekFrom: string;
  weekTo: string;
  weekUntil: string;
  baselineFrom: string;
  sampleStatus: WeeklySampleStatus;
  recommendedVerdict: WeeklyRecommendedVerdict;
  hasPublishingIssues: boolean;
  totalPublishedWeekPosts: number;
  totalWeekImpressions: number;
  channels: WeeklyChannelRollup[];
  signals: WeeklyDiagnosticSignal[];
  topWinners: WeeklyPostHighlight[];
  bottomUnderperformers: WeeklyPostHighlight[];
  priorExperiment: PriorWeeklyExperiment | null;
}

export interface ComputeWeeklyPerformanceRollupInput {
  now: Date;
  posts: readonly WeeklyMetricPostInput[];
  priorExperiment?: PriorWeeklyExperiment | null;
}

export interface WeeklyPerformancePacket {
  rollup: WeeklyPerformanceRollup;
  markdown: string;
}

export interface MonthlyExperimentLedger {
  entries: WeeklyExperimentLedgerEntry[];
  markdown: string;
}

interface MeasuredPost {
  post: WeeklyMetricPostInput;
  inWeek: boolean;
  reach: number | null;
  engagements: number | null;
  engagementRate: number | null;
  missingStats: boolean;
}

const optionalClicksSchema = z
  .object({
    metrics: z
      .object({
        clicks: z.number().int().min(0).nullable().optional(),
      })
      .optional(),
  })
  .passthrough();

/** Exact statistical median of finite numeric values; null when empty. */
export function median(values: readonly number[]): number | null {
  const finite = values.filter((value) => Number.isFinite(value));
  if (finite.length === 0) return null;
  const sorted = [...finite].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[middle] ?? null;
  }
  const low = sorted[middle - 1];
  const high = sorted[middle];
  if (low === undefined || high === undefined) return null;
  return (low + high) / 2;
}

function utcDay(at: Date, offsetDays = 0): string {
  return new Date(at.getTime() + offsetDays * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

function reviewWindow(now: Date): {
  weekFrom: string;
  weekTo: string;
  weekUntil: string;
  baselineFrom: string;
  weekStartMs: number;
  weekEndMs: number;
  baselineStartMs: number;
} {
  const weekFrom = utcDay(now, -WEEKLY_REVIEW_DAYS);
  const weekTo = utcDay(now, -1);
  const weekUntil = utcDay(now, 0);
  const weekStartMs = new Date(`${weekFrom}T00:00:00Z`).getTime();
  const weekEndMs = new Date(`${weekUntil}T00:00:00Z`).getTime();
  const baselineStartMs = weekStartMs - BASELINE_WINDOW_DAYS * DAY_MS;
  const baselineFrom = new Date(baselineStartMs).toISOString().slice(0, 10);
  return {
    weekFrom,
    weekTo,
    weekUntil,
    baselineFrom,
    weekStartMs,
    weekEndMs,
    baselineStartMs,
  };
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function formatPercent(rate: number | null): string {
  if (rate === null) return "n/a";
  return `${(rate * 100).toFixed(2)}%`;
}

function formatRatio(ratio: number | null): string {
  if (ratio === null) return "n/a";
  return `${ratio.toFixed(2)}x`;
}

function formatNumber(value: number | null): string {
  if (value === null) return "n/a";
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

/** Extracts the first non-empty line of post copy as a compact hook preview. */
export function extractFirstLineHook(text: string, maxChars = 100): string {
  const firstLine =
    text
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, " ").trim())
      .find((line) => line.length > 0) ?? "";
  if (firstLine.length <= maxChars) return firstLine;
  return `${firstLine.slice(0, maxChars - 3).trimEnd()}...`;
}

function parsePostMetrics(raw: unknown): {
  hasStats: boolean;
  statsError: string | null;
  impressions: number | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  clicks: number | null;
} {
  const parsed = socialPostStatisticsSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      hasStats: false,
      statsError: null,
      impressions: null,
      views: null,
      likes: null,
      comments: null,
      shares: null,
      saves: null,
      clicks: null,
    };
  }
  const { metrics, error } = parsed.data;
  const clicksParsed = optionalClicksSchema.safeParse(raw);
  const clicks = clicksParsed.success
    ? (clicksParsed.data.metrics?.clicks ?? null)
    : null;
  const hasAnyMetric =
    metrics.impressions !== null ||
    metrics.views !== null ||
    metrics.likes !== null ||
    metrics.comments !== null ||
    metrics.shares !== null ||
    metrics.saves !== null;
  return {
    hasStats: error === null && hasAnyMetric,
    statsError: error,
    impressions: metrics.impressions,
    views: metrics.views,
    likes: metrics.likes,
    comments: metrics.comments,
    shares: metrics.shares,
    saves: metrics.saves,
    clicks,
  };
}

function measurePost(
  post: WeeklyMetricPostInput,
  inWeek: boolean,
): MeasuredPost {
  const reach = post.impressions ?? post.views;
  const engagementParts = [post.likes, post.comments, post.shares, post.saves];
  const hasAnyEngagement = engagementParts.some((part) => part !== null);
  const engagements = hasAnyEngagement
    ? (post.likes ?? 0) +
      (post.comments ?? 0) +
      (post.shares ?? 0) +
      (post.saves ?? 0)
    : null;
  const engagementRate =
    reach !== null && reach > 0 && engagements !== null
      ? engagements / reach
      : null;
  const missingStats =
    !post.hasStats ||
    post.statsError !== null ||
    (reach === null && engagements === null);
  return {
    post,
    inWeek,
    reach,
    engagements,
    engagementRate,
    missingStats,
  };
}

function nonNullNumbers(values: readonly (number | null)[]): number[] {
  const result: number[] = [];
  for (const value of values) {
    if (value !== null) result.push(value);
  }
  return result;
}

function buildSegmentRollups(
  posts: readonly MeasuredPost[],
  keyOf: (post: WeeklyMetricPostInput) => string | null,
  channelReferenceEr: number | null,
): WeeklySegmentRollup[] {
  const grouped = new Map<string, MeasuredPost[]>();
  for (const item of posts) {
    const rawKey = keyOf(item.post)?.trim();
    if (!rawKey) continue;
    const bucket = grouped.get(rawKey);
    if (bucket) {
      bucket.push(item);
    } else {
      grouped.set(rawKey, [item]);
    }
  }
  const rollups: WeeklySegmentRollup[] = [];
  for (const [key, items] of grouped.entries()) {
    const measuredImpressions = nonNullNumbers(items.map((item) => item.reach));
    const measuredErs = nonNullNumbers(
      items.map((item) => item.engagementRate),
    );
    const medianImpressions = median(measuredImpressions);
    const medianEngagementRate = median(measuredErs);
    const erRatioToChannelMedian =
      medianEngagementRate !== null &&
      channelReferenceEr !== null &&
      channelReferenceEr > 0
        ? roundTo(medianEngagementRate / channelReferenceEr, 4)
        : null;
    rollups.push({
      key,
      postCount: items.length,
      weekPostCount: items.filter((item) => item.inWeek).length,
      medianImpressions,
      medianEngagementRate,
      erRatioToChannelMedian,
      postIds: items.map((item) => item.post.id).sort(),
    });
  }
  return rollups.sort((a, b) => {
    const erDiff =
      (b.medianEngagementRate ?? -1) - (a.medianEngagementRate ?? -1);
    if (erDiff !== 0) return erDiff;
    const countDiff = b.postCount - a.postCount;
    if (countDiff !== 0) return countDiff;
    return a.key.localeCompare(b.key);
  });
}

function toHighlight(item: MeasuredPost): WeeklyPostHighlight {
  return {
    postId: item.post.id,
    provider: item.post.provider,
    hook: extractFirstLineHook(item.post.text),
    impressions: item.reach ?? 0,
    engagements: item.engagements,
    engagementRate: item.engagementRate,
    clicks: item.post.clicks,
    format: item.post.format,
    pillar: item.post.pillar,
    stage: item.post.stage,
  };
}

function compareHighlightsDesc(a: MeasuredPost, b: MeasuredPost): number {
  const erDiff = (b.engagementRate ?? -1) - (a.engagementRate ?? -1);
  if (erDiff !== 0) return erDiff;
  const reachDiff = (b.reach ?? -1) - (a.reach ?? -1);
  if (reachDiff !== 0) return reachDiff;
  return a.post.id.localeCompare(b.post.id);
}

function compareHighlightsAsc(a: MeasuredPost, b: MeasuredPost): number {
  const erDiff =
    (a.engagementRate ?? Number.POSITIVE_INFINITY) -
    (b.engagementRate ?? Number.POSITIVE_INFINITY);
  if (erDiff !== 0) return erDiff;
  const reachDiff =
    (a.reach ?? Number.POSITIVE_INFINITY) -
    (b.reach ?? Number.POSITIVE_INFINITY);
  if (reachDiff !== 0) return reachDiff;
  return a.post.id.localeCompare(b.post.id);
}

/**
 * Pure deterministic rollup comparing the last 7 days of published posts
 * against the prior 28-day baseline using per-channel and per-segment medians,
 * enforcing the sample-size noise guard and emitting exact diagnostic signals.
 */
export function computeWeeklyPerformanceRollup(
  input: ComputeWeeklyPerformanceRollupInput,
): WeeklyPerformanceRollup {
  const win = reviewWindow(input.now);
  const byChannel = new Map<
    string,
    {
      weekPublished: MeasuredPost[];
      baselinePublished: MeasuredPost[];
      weekFailedOrMissed: WeeklyMetricPostInput[];
    }
  >();

  const ensureChannel = (provider: string) => {
    let entry = byChannel.get(provider);
    if (!entry) {
      entry = {
        weekPublished: [],
        baselinePublished: [],
        weekFailedOrMissed: [],
      };
      byChannel.set(provider, entry);
    }
    return entry;
  };

  for (const post of input.posts) {
    if (post.status === "PUBLISHED") {
      const stamp = post.publishedAt ?? post.scheduledAt;
      if (!stamp) continue;
      const ms = stamp.getTime();
      if (ms >= win.weekStartMs && ms < win.weekEndMs) {
        ensureChannel(post.provider).weekPublished.push(
          measurePost(post, true),
        );
      } else if (ms >= win.baselineStartMs && ms < win.weekStartMs) {
        ensureChannel(post.provider).baselinePublished.push(
          measurePost(post, false),
        );
      }
    } else if (post.status === "FAILED" || post.status === "MISSED") {
      const stamp = post.scheduledAt ?? post.publishedAt;
      if (!stamp) continue;
      const ms = stamp.getTime();
      if (ms >= win.weekStartMs && ms < win.weekEndMs) {
        ensureChannel(post.provider).weekFailedOrMissed.push(post);
      }
    }
  }

  const channels: WeeklyChannelRollup[] = [];
  const signals: WeeklyDiagnosticSignal[] = [];
  const allWeekPublished: MeasuredPost[] = [];

  for (const provider of [...byChannel.keys()].sort()) {
    const bucket = byChannel.get(provider);
    if (!bucket) continue;
    const { weekPublished, baselinePublished, weekFailedOrMissed } = bucket;
    allWeekPublished.push(...weekPublished);

    const combinedPublished = [...baselinePublished, ...weekPublished];
    const weekReaches = nonNullNumbers(weekPublished.map((item) => item.reach));
    const weekErs = nonNullNumbers(
      weekPublished.map((item) => item.engagementRate),
    );
    const baselineReaches = nonNullNumbers(
      baselinePublished.map((item) => item.reach),
    );
    const baselineErs = nonNullNumbers(
      baselinePublished.map((item) => item.engagementRate),
    );
    const combinedReaches = nonNullNumbers(
      combinedPublished.map((item) => item.reach),
    );
    const combinedErs = nonNullNumbers(
      combinedPublished.map((item) => item.engagementRate),
    );

    const baselineMedianImpressions =
      baselineReaches.length > 0
        ? median(baselineReaches)
        : median(combinedReaches);
    const baselineMedianEngagementRate =
      baselineErs.length > 0 ? median(baselineErs) : median(combinedErs);
    const baselineSource: WeeklyBaselineSource =
      baselineReaches.length > 0 && baselineErs.length > 0
        ? "prior_28d"
        : combinedReaches.length > 0 || combinedErs.length > 0
          ? "combined_window"
          : "none";

    const weekMedianImpressions = median(weekReaches);
    const weekMedianEngagementRate = median(weekErs);
    const totalWeekImpressions = weekReaches.reduce((sum, n) => sum + n, 0);
    const publishedTotalCount = weekPublished.length + baselinePublished.length;
    const missingStatsPosts = weekPublished.filter((item) => item.missingStats);

    const sampleGuardReasons: string[] = [];
    if (publishedTotalCount < MIN_CHANNEL_SAMPLE_POSTS) {
      sampleGuardReasons.push(
        `published_posts_below_${MIN_CHANNEL_SAMPLE_POSTS}`,
      );
    }
    if (totalWeekImpressions < MIN_CHANNEL_WEEKLY_IMPRESSIONS) {
      sampleGuardReasons.push(
        `weekly_impressions_below_${MIN_CHANNEL_WEEKLY_IMPRESSIONS}`,
      );
    }
    const sampleStatus: WeeklySampleStatus =
      sampleGuardReasons.length === 0 ? "sufficient" : "insufficient_sample";

    const byFormat = buildSegmentRollups(
      combinedPublished,
      (post) => post.format,
      baselineMedianEngagementRate,
    );
    const byPillar = buildSegmentRollups(
      combinedPublished,
      (post) => post.pillar,
      baselineMedianEngagementRate,
    );
    const byStage = buildSegmentRollups(
      combinedPublished,
      (post) => post.stage,
      baselineMedianEngagementRate,
    );

    channels.push({
      provider,
      publishedWeekCount: weekPublished.length,
      publishedBaselineCount: baselinePublished.length,
      publishedTotalCount,
      measuredWeekCount: weekReaches.length,
      totalWeekImpressions,
      failedOrMissedCount: weekFailedOrMissed.length,
      missingStatsCount: missingStatsPosts.length,
      baselineSource,
      baselineMedianImpressions,
      baselineMedianEngagementRate,
      weekMedianImpressions,
      weekMedianEngagementRate,
      sampleStatus,
      sampleGuardReasons,
      byFormat,
      byPillar,
      byStage,
    });

    // Operational failures are always surfaced even on insufficient samples,
    // because fixing publishing or tracking bugs is allowed while holding strategy.
    if (weekFailedOrMissed.length > 0 || missingStatsPosts.length > 0) {
      const affectedIds = [
        ...new Set([
          ...weekFailedOrMissed.map((post) => post.id),
          ...missingStatsPosts.map((item) => item.post.id),
        ]),
      ].sort();
      signals.push({
        code: "publishing_failures",
        channel: provider,
        postIds: affectedIds,
        metrics: {
          failedOrMissedCount: weekFailedOrMissed.length,
          missingStatsCount: missingStatsPosts.length,
          totalAffected: affectedIds.length,
        },
        action:
          "Investigate and repair failed or missed publishing and missing post statistics before pivoting strategy.",
      });
    }

    // Noise guard: never emit strategy-pivot signals on channels below sample minimums.
    if (sampleStatus !== "sufficient") continue;

    if (
      baselineMedianImpressions !== null &&
      baselineMedianImpressions > 0 &&
      baselineMedianEngagementRate !== null &&
      baselineMedianEngagementRate > 0
    ) {
      const highReachLowEr = weekPublished.filter(
        (item) =>
          item.reach !== null &&
          item.engagementRate !== null &&
          item.reach >= HIGH_REACH_RATIO * baselineMedianImpressions &&
          item.engagementRate < LOW_ER_RATIO * baselineMedianEngagementRate,
      );
      if (highReachLowEr.length > 0) {
        const peakReach = Math.max(
          ...highReachLowEr.map((item) => item.reach ?? 0),
        );
        const lowestEr = Math.min(
          ...highReachLowEr.map((item) => item.engagementRate ?? 0),
        );
        signals.push({
          code: "high_reach_low_er",
          channel: provider,
          postIds: highReachLowEr.map((item) => item.post.id).sort(),
          metrics: {
            matchingPostCount: highReachLowEr.length,
            channelMedianImpressions: baselineMedianImpressions,
            channelMedianEngagementRate: roundTo(
              baselineMedianEngagementRate,
              6,
            ),
            peakImpressions: peakReach,
            lowestEngagementRate: roundTo(lowestEr, 6),
            reachRatio: roundTo(peakReach / baselineMedianImpressions, 2),
            erRatio: roundTo(lowestEr / baselineMedianEngagementRate, 2),
          },
          action:
            "Hook worked but body or payoff was weak; tighten copy angle and ending rather than changing topic or schedule.",
        });
      }

      const lowReachHighEr = weekPublished.filter(
        (item) =>
          item.reach !== null &&
          item.engagementRate !== null &&
          item.reach < LOW_REACH_RATIO * baselineMedianImpressions &&
          item.engagementRate > HIGH_ER_RATIO * baselineMedianEngagementRate,
      );
      if (lowReachHighEr.length > 0) {
        const lowestReach = Math.min(
          ...lowReachHighEr.map((item) => item.reach ?? 0),
        );
        const peakEr = Math.max(
          ...lowReachHighEr.map((item) => item.engagementRate ?? 0),
        );
        signals.push({
          code: "low_reach_high_er",
          channel: provider,
          postIds: lowReachHighEr.map((item) => item.post.id).sort(),
          metrics: {
            matchingPostCount: lowReachHighEr.length,
            channelMedianImpressions: baselineMedianImpressions,
            channelMedianEngagementRate: roundTo(
              baselineMedianEngagementRate,
              6,
            ),
            lowestImpressions: lowestReach,
            peakEngagementRate: roundTo(peakEr, 6),
            reachRatio: roundTo(lowestReach / baselineMedianImpressions, 2),
            erRatio: roundTo(peakEr / baselineMedianEngagementRate, 2),
          },
          action:
            "Content resonated with viewers but distribution was weak; keep topic and test opening hook, native format, or posting time.",
        });
      }
    }

    if (
      baselineMedianEngagementRate !== null &&
      baselineMedianEngagementRate > 0
    ) {
      const segmentDimensions: readonly (readonly [
        "pillar" | "format",
        readonly WeeklySegmentRollup[],
      ])[] = [
        ["pillar", byPillar],
        ["format", byFormat],
      ];
      for (const [dimension, segments] of segmentDimensions) {
        for (const segment of segments) {
          if (
            segment.postCount < MIN_SEGMENT_POSTS ||
            segment.medianEngagementRate === null
          ) {
            continue;
          }
          const ratio =
            segment.medianEngagementRate / baselineMedianEngagementRate;
          if (ratio >= WINNING_SEGMENT_RATIO) {
            signals.push({
              code: "winning_segment",
              channel: provider,
              dimension,
              segment: segment.key,
              postIds: segment.postIds,
              metrics: {
                postCount: segment.postCount,
                segmentMedianEngagementRate: roundTo(
                  segment.medianEngagementRate,
                  6,
                ),
                channelMedianEngagementRate: roundTo(
                  baselineMedianEngagementRate,
                  6,
                ),
                erRatio: roundTo(ratio, 2),
              },
              action: `Scale ${dimension} "${segment.key}" share by +15% to +20% next week.`,
            });
          } else if (ratio < UNDERPERFORMING_SEGMENT_RATIO) {
            signals.push({
              code: "underperforming_segment",
              channel: provider,
              dimension,
              segment: segment.key,
              postIds: segment.postIds,
              metrics: {
                postCount: segment.postCount,
                segmentMedianEngagementRate: roundTo(
                  segment.medianEngagementRate,
                  6,
                ),
                channelMedianEngagementRate: roundTo(
                  baselineMedianEngagementRate,
                  6,
                ),
                erRatio: roundTo(ratio, 2),
              },
              action: `Trim ${dimension} "${segment.key}" share next week and reallocate slots to proven themes or one focused test.`,
            });
          }
        }
      }

      const clickTracked = combinedPublished.filter(
        (item) => item.post.clicks !== null && item.engagementRate !== null,
      );
      const highErZeroClicks = clickTracked.filter(
        (item) =>
          (item.engagementRate ?? 0) >= baselineMedianEngagementRate &&
          item.post.clicks === 0,
      );
      if (highErZeroClicks.length >= MIN_ZERO_CLICK_POSTS) {
        const matchingMedianEr =
          median(
            nonNullNumbers(highErZeroClicks.map((item) => item.engagementRate)),
          ) ?? baselineMedianEngagementRate;
        signals.push({
          code: "high_er_zero_clicks",
          channel: provider,
          postIds: highErZeroClicks.map((item) => item.post.id).sort(),
          metrics: {
            matchingPostCount: highErZeroClicks.length,
            trackedPostCount: clickTracked.length,
            channelMedianEngagementRate: roundTo(
              baselineMedianEngagementRate,
              6,
            ),
            matchingMedianEngagementRate: roundTo(matchingMedianEr, 6),
            clicks: 0,
          },
          action:
            "Shift 10% to 15% of upcoming posts toward desire and action offer pieces with one clear next step.",
        });
      }
    }
  }

  const measuredWeekPosts = allWeekPublished.filter(
    (item) => item.reach !== null && item.reach > 0,
  );
  const topCandidates = [...measuredWeekPosts].sort(compareHighlightsDesc);
  const topWinners = topCandidates.slice(0, 3).map(toHighlight);
  const topWinnerIds = new Set(topWinners.map((item) => item.postId));
  const bottomUnderperformers = [...measuredWeekPosts]
    .filter((item) => !topWinnerIds.has(item.post.id))
    .sort(compareHighlightsAsc)
    .slice(0, 3)
    .map(toHighlight);

  const overallSampleStatus: WeeklySampleStatus = channels.some(
    (channel) => channel.sampleStatus === "sufficient",
  )
    ? "sufficient"
    : "insufficient_sample";
  const hasPublishingIssues = signals.some(
    (signal) => signal.code === "publishing_failures",
  );
  const hasPerformanceSignals = signals.some(
    (signal) => signal.code !== "publishing_failures",
  );

  let recommendedVerdict: WeeklyRecommendedVerdict;
  if (overallSampleStatus === "insufficient_sample") {
    recommendedVerdict = "hold";
  } else if (hasPublishingIssues) {
    recommendedVerdict = "fix";
  } else if (hasPerformanceSignals) {
    recommendedVerdict = "test";
  } else {
    recommendedVerdict = "hold";
  }

  return {
    weekFrom: win.weekFrom,
    weekTo: win.weekTo,
    weekUntil: win.weekUntil,
    baselineFrom: win.baselineFrom,
    sampleStatus: overallSampleStatus,
    recommendedVerdict,
    hasPublishingIssues,
    totalPublishedWeekPosts: allWeekPublished.length,
    totalWeekImpressions: channels.reduce(
      (sum, channel) => sum + channel.totalWeekImpressions,
      0,
    ),
    channels,
    signals,
    topWinners,
    bottomUnderperformers,
    priorExperiment: input.priorExperiment ?? null,
  };
}

/** Extracts the most recent prior weekly experiment from Cuso report cards. */
export function extractPriorWeeklyExperiment(
  reports: readonly CmoUpdateRecord[],
): PriorWeeklyExperiment | null {
  for (const report of reports) {
    if (report.kind !== "weekly" || !report.experiment) continue;
    return {
      reportId: report.id,
      date: report.at.slice(0, 10),
      verdict: report.verdict ?? null,
      experiment: report.experiment,
    };
  }
  return null;
}

/** Extracts recent weekly experiment records newest-first for monthly strategy runs. */
export function extractWeeklyExperimentLedger(
  reports: readonly CmoUpdateRecord[],
  limit = DEFAULT_LEDGER_LIMIT,
): WeeklyExperimentLedgerEntry[] {
  const entries: WeeklyExperimentLedgerEntry[] = [];
  for (const report of reports) {
    if (report.kind !== "weekly" || !report.experiment) continue;
    entries.push({
      reportId: report.id,
      date: report.at.slice(0, 10),
      verdict: report.verdict ?? null,
      experiment: report.experiment,
      learnings: report.learnings ?? [],
    });
    if (entries.length >= limit) break;
  }
  return entries;
}

/** Formats the deterministic weekly performance rollup for `cmo-weekly-review`. */
export function formatWeeklyPerformancePacket(
  rollup: WeeklyPerformanceRollup,
): string {
  const lines: string[] = [
    `## Weekly performance rollup (${rollup.weekFrom} to ${rollup.weekTo}, baseline ${rollup.baselineFrom} to ${rollup.weekFrom})`,
    `- sampleStatus: ${rollup.sampleStatus}`,
    `- recommendedVerdict: ${rollup.recommendedVerdict}`,
    `- weeklyPublishedPosts: ${rollup.totalPublishedWeekPosts}, weeklyTotalViews: ${rollup.totalWeekImpressions}`,
    ...(rollup.sampleStatus === "insufficient_sample"
      ? [
          `- sampleGuard: HOLD strategy (fewer than ${MIN_CHANNEL_SAMPLE_POSTS} published posts in the 35-day window or fewer than ${MIN_CHANNEL_WEEKLY_IMPRESSIONS} weekly views on every channel). Do not pivot pillars, formats, or schedule on noise; only fix publishing or tracking bugs.`,
        ]
      : [
          "- adaptationGuardrails: Follow the weekly-adaptation playbook (read_skill weekly-adaptation). Change at most 2 variables this week and record experiment in report_update.",
        ]),
    "",
    "### Prior weekly experiment to grade first",
    ...(rollup.priorExperiment
      ? [
          `- reportDate: ${rollup.priorExperiment.date} (verdict: ${rollup.priorExperiment.verdict ?? "none"})`,
          `- hypothesis: ${rollup.priorExperiment.experiment.hypothesis}`,
          `- change: ${rollup.priorExperiment.experiment.change}`,
          `- successMetric: ${rollup.priorExperiment.experiment.successMetric}`,
          "- requiredAction: Grade experiment.priorOutcome as won, lost, or inconclusive in report_update before proposing any new test.",
        ]
      : [
          "- none recorded yet (set experiment.priorOutcome to none when logging your next experiment).",
        ]),
    "",
    "### Channel medians (median-based, outlier-resilient)",
    ...(rollup.channels.length > 0
      ? rollup.channels.flatMap((channel) => {
          const summary = [
            `- ${channel.provider}: sample=${channel.sampleStatus}`,
            `posts=${channel.publishedWeekCount}w/${channel.publishedBaselineCount}b (${channel.publishedTotalCount} total)`,
            `weekViews=${channel.totalWeekImpressions}`,
            `baselineMedianViews=${formatNumber(channel.baselineMedianImpressions)}`,
            `baselineMedianER=${formatPercent(channel.baselineMedianEngagementRate)}`,
            `weekMedianViews=${formatNumber(channel.weekMedianImpressions)}`,
            `weekMedianER=${formatPercent(channel.weekMedianEngagementRate)}`,
            ...(channel.failedOrMissedCount > 0 || channel.missingStatsCount > 0
              ? [
                  `issues=${channel.failedOrMissedCount} failed/missed, ${channel.missingStatsCount} missing stats`,
                ]
              : []),
          ].join(" | ");
          const segmentLines: string[] = [];
          if (channel.byPillar.length > 0) {
            segmentLines.push(
              `  - pillars: ${channel.byPillar
                .slice(0, 6)
                .map(
                  (seg) =>
                    `${seg.key} (n=${seg.postCount}, medER=${formatPercent(seg.medianEngagementRate)}, ${formatRatio(seg.erRatioToChannelMedian)})`,
                )
                .join("; ")}`,
            );
          }
          if (channel.byFormat.length > 0) {
            segmentLines.push(
              `  - formats: ${channel.byFormat
                .slice(0, 6)
                .map(
                  (seg) =>
                    `${seg.key} (n=${seg.postCount}, medER=${formatPercent(seg.medianEngagementRate)}, ${formatRatio(seg.erRatioToChannelMedian)})`,
                )
                .join("; ")}`,
            );
          }
          if (channel.byStage.length > 0) {
            segmentLines.push(
              `  - stages: ${channel.byStage
                .slice(0, 4)
                .map(
                  (seg) =>
                    `${seg.key} (n=${seg.postCount}, medER=${formatPercent(seg.medianEngagementRate)}, ${formatRatio(seg.erRatioToChannelMedian)})`,
                )
                .join("; ")}`,
            );
          }
          return [summary, ...segmentLines];
        })
      : ["- none"]),
    "",
    "### Deterministic diagnostic signals",
    ...(rollup.signals.length > 0
      ? rollup.signals.map((signal) => {
          const target = signal.segment
            ? ` [${signal.dimension}:${signal.segment}]`
            : "";
          const metricPairs = Object.entries(signal.metrics)
            .map(([key, value]) => `${key}=${value}`)
            .join(", ");
          const postsPart =
            signal.postIds.length > 0
              ? ` posts=[${signal.postIds.slice(0, 6).join(", ")}]`
              : "";
          return `- ${signal.code} (${signal.channel}${target}): ${metricPairs}${postsPart} -> ${signal.action}`;
        })
      : ["- none"]),
    "",
    "### Top 3 winners (last 7 days)",
    ...(rollup.topWinners.length > 0
      ? rollup.topWinners.map(formatHighlightLine)
      : ["- none"]),
    "",
    "### Bottom 3 underperformers (last 7 days)",
    ...(rollup.bottomUnderperformers.length > 0
      ? rollup.bottomUnderperformers.map(formatHighlightLine)
      : ["- none"]),
  ];
  return lines.join("\n");
}

function formatHighlightLine(item: WeeklyPostHighlight): string {
  const tags = [item.format, item.pillar, item.stage]
    .filter((tag): tag is string => Boolean(tag))
    .join("/");
  const clicksPart = item.clicks !== null ? `, clicks=${item.clicks}` : "";
  const tagPart = tags ? ` [${tags}]` : "";
  return `- ${item.postId} (${item.provider}${tagPart}): views=${item.impressions}, reactions=${formatNumber(item.engagements)}, ER=${formatPercent(item.engagementRate)}${clicksPart} | "${item.hook}"`;
}

/** Formats the recent weekly experiment ledger for `cmo-monthly-strategy`. */
export function formatMonthlyExperimentLedger(
  entries: readonly WeeklyExperimentLedgerEntry[],
): string {
  const lines: string[] = [
    "## Weekly experiment ledger (recent weeks)",
    ...(entries.length > 0
      ? entries.map((entry) => {
          const learningsPart =
            entry.learnings.length > 0
              ? ` | learnings: ${entry.learnings.join("; ")}`
              : "";
          return `- ${entry.date} (verdict=${entry.verdict ?? "none"}, priorOutcome=${entry.experiment.priorOutcome}): change="${entry.experiment.change}" | hypothesis="${entry.experiment.hypothesis}" | target="${entry.experiment.successMetric}"${learningsPart}`;
        })
      : [
          "- none recorded yet; start tracking structured weekly experiments in report_update.",
        ]),
  ];
  return lines.join("\n");
}

export interface BuildWeeklyPerformancePacketInput {
  sokoBotId: string;
  projectId: string;
  now: Date;
  strategy: {
    calendar: readonly Pick<
      MarketingStrategyPlan["calendar"][number],
      "id" | "socialPostId" | "format" | "pillar" | "stage"
    >[];
  } | null;
  reports?: readonly CmoUpdateRecord[];
}

/**
 * Loads the last 35 days of project SocialPosts (7d review + 28d baseline),
 * joins strategy calendar metadata, extracts the latest prior weekly
 * experiment, and returns the deterministic rollup + formatted packet block.
 */
export async function buildWeeklyPerformancePacket(
  input: BuildWeeklyPerformancePacketInput,
  db: Prisma.TransactionClient = prisma,
): Promise<WeeklyPerformancePacket> {
  const win = reviewWindow(input.now);
  const baselineStart = new Date(win.baselineStartMs);
  const weekEnd = new Date(win.weekEndMs);

  const [rawPosts, reports] = await Promise.all([
    db.socialPost.findMany({
      where: {
        projectId: input.projectId,
        status: { in: ["PUBLISHED", "FAILED", "MISSED"] },
        OR: [
          {
            publishedAt: {
              gte: baselineStart,
              lt: weekEnd,
            },
          },
          {
            publishedAt: null,
            scheduledAt: {
              gte: baselineStart,
              lt: weekEnd,
            },
          },
        ],
      },
      orderBy: [{ publishedAt: "asc" }, { scheduledAt: "asc" }],
      take: 500,
      select: {
        id: true,
        provider: true,
        status: true,
        publishedAt: true,
        scheduledAt: true,
        text: true,
        statistics: true,
        planning: true,
      },
    }),
    input.reports
      ? Promise.resolve(input.reports)
      : listCmoReports(input.sokoBotId, REPORT_FETCH_LIMIT, db),
  ]);

  type CalendarLookupEntry = Pick<
    MarketingStrategyPlan["calendar"][number],
    "id" | "socialPostId" | "format" | "pillar" | "stage"
  >;
  const calendarBySocialPostId = new Map<string, CalendarLookupEntry>();
  const calendarByEntryId = new Map<string, CalendarLookupEntry>();
  for (const entry of input.strategy?.calendar ?? []) {
    calendarByEntryId.set(entry.id, entry);
    if (entry.socialPostId) {
      calendarBySocialPostId.set(entry.socialPostId, entry);
    }
  }

  const posts: WeeklyMetricPostInput[] = rawPosts.map((post) => {
    const stats = parsePostMetrics(post.statistics);
    const planning = parseSocialPostPlanning(post.planning);
    const calendarEntry =
      calendarBySocialPostId.get(post.id) ??
      (planning?.id ? calendarByEntryId.get(planning.id) : undefined) ??
      calendarByEntryId.get(post.id);
    return {
      id: post.id,
      provider: post.provider,
      status: post.status,
      publishedAt: post.publishedAt,
      scheduledAt: post.scheduledAt,
      text: post.text,
      impressions: stats.impressions,
      views: stats.views,
      likes: stats.likes,
      comments: stats.comments,
      shares: stats.shares,
      saves: stats.saves,
      clicks: stats.clicks,
      hasStats: stats.hasStats,
      statsError: stats.statsError,
      format: planning?.format ?? calendarEntry?.format ?? null,
      pillar: planning?.pillar ?? calendarEntry?.pillar ?? null,
      stage: planning?.stage ?? calendarEntry?.stage ?? null,
    };
  });

  const priorExperiment = extractPriorWeeklyExperiment(reports);
  const rollup = computeWeeklyPerformanceRollup({
    now: input.now,
    posts,
    priorExperiment,
  });
  return {
    rollup,
    markdown: formatWeeklyPerformancePacket(rollup),
  };
}

export interface BuildMonthlyExperimentLedgerInput {
  sokoBotId: string;
  reports?: readonly CmoUpdateRecord[];
  limit?: number;
}

/** Loads recent weekly experiments and formats the monthly ledger block. */
export async function buildMonthlyExperimentLedger(
  input: BuildMonthlyExperimentLedgerInput,
  db: Prisma.TransactionClient = prisma,
): Promise<MonthlyExperimentLedger> {
  const reports =
    input.reports ??
    (await listCmoReports(input.sokoBotId, REPORT_FETCH_LIMIT, db));
  const entries = extractWeeklyExperimentLedger(
    reports,
    input.limit ?? DEFAULT_LEDGER_LIMIT,
  );
  return {
    entries,
    markdown: formatMonthlyExperimentLedger(entries),
  };
}
