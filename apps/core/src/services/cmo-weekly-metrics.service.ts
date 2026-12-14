import type { Prisma } from "@sokosumi/database";
import type {
  CMO_WEEKLY_VERDICTS,
  CmoWeeklyExperiment,
  MarketingStrategyPlan,
} from "@sokosumi/soko-bot";
import prisma from "@/lib/db/prisma";
import { socialPostStatisticsSchema } from "@/schemas/social-post-statistics.schema";
import {
  type CmoUpdateRecord,
  listCmoReports,
} from "@/services/cmo-reports.service";
import { parseSocialPostPlanning } from "@/services/marketing-strategy.service";
import {
  compareDemand,
  hasConversion,
  loadPostOutcomes,
  type PostOutcomes,
} from "./cmo-outcomes";

const DAY_MS = 86_400_000;

export const WEEKLY_REVIEW_DAYS = 7;
export const BASELINE_WINDOW_DAYS = 28;
export const MIN_CHANNEL_SAMPLE_POSTS = 10;
export const MIN_CHANNEL_WEEKLY_IMPRESSIONS = 500;
export const MIN_SEGMENT_POSTS = 3;
export const MIN_ZERO_CLICK_POSTS = 3;

export const MAX_SEGMENT_KEY_CHARS = 80;
export const MAX_SIGNALS = 16;
export const MAX_WEEKLY_PACKET_CHARS = 6_000;
export const MAX_MONTHLY_LEDGER_CHARS = 3_000;

const WEEK_PUBLISHED_TAKE = 500;
const WEEK_FAILURES_TAKE = 200;
const BASELINE_PUBLISHED_TAKE = 1_500;
const PACKET_TRUNCATION_NOTE = "- (truncated to fit turn packet budget)";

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

export interface WeeklyMetricPostInput extends PostOutcomes {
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
  measuredPostCount: number;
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

export interface WeeklyPostHighlight extends PostOutcomes {
  postId: string;
  provider: string;
  hook: string;
  impressions: number | null;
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
  reachStandouts: WeeklyPostHighlight[];
  conversionsWithoutClicks: WeeklyPostHighlight[];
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
  clicks: number | null;
  missingStats: boolean;
}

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

export function parsePostMetrics(raw: unknown): {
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
  const clicks = metrics.clicks ?? null;
  const hasAnyMetric =
    metrics.impressions !== null ||
    metrics.views !== null ||
    metrics.likes !== null ||
    metrics.comments !== null ||
    metrics.shares !== null ||
    metrics.saves !== null ||
    clicks !== null;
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

function sanitizeMetric(value: number | null): number | null {
  return value !== null && Number.isFinite(value) && value >= 0 ? value : null;
}

function clipSegmentKey(value: string): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= MAX_SEGMENT_KEY_CHARS) return normalized;
  return `${normalized.slice(0, MAX_SEGMENT_KEY_CHARS - 3).trimEnd()}...`;
}

function measurePost(
  post: WeeklyMetricPostInput,
  inWeek: boolean,
): MeasuredPost {
  const impressions = sanitizeMetric(post.impressions);
  const views = sanitizeMetric(post.views);
  const likes = sanitizeMetric(post.likes);
  const comments = sanitizeMetric(post.comments);
  const shares = sanitizeMetric(post.shares);
  const saves = sanitizeMetric(post.saves);
  const clicks =
    post.hasStats && !post.statsError ? sanitizeMetric(post.clicks) : null;
  // Video platforms often record impressions: 0 alongside positive views; treat
  // positive views as reach whenever impressions is null or 0.
  const reach =
    impressions !== null && impressions > 0
      ? impressions
      : views !== null && views > 0
        ? views
        : (impressions ?? views);
  const engagementParts = [likes, comments, shares, saves];
  const hasAnyEngagement = engagementParts.some((part) => part !== null);
  const engagements = hasAnyEngagement
    ? (likes ?? 0) + (comments ?? 0) + (shares ?? 0) + (saves ?? 0)
    : null;
  const engagementRate =
    reach !== null && reach > 0 && engagements !== null
      ? engagements / reach
      : null;
  const missingStats =
    !post.hasStats ||
    post.statsError !== null ||
    (reach === null &&
      engagements === null &&
      clicks === null &&
      !hasConversion(post));
  return {
    post,
    inWeek,
    reach,
    engagements,
    engagementRate,
    clicks,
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
    const rawKey = keyOf(item.post);
    if (!rawKey) continue;
    const key = clipSegmentKey(rawKey);
    if (!key) continue;
    const bucket = grouped.get(key);
    if (bucket) {
      bucket.push(item);
    } else {
      grouped.set(key, [item]);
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
      measuredPostCount: measuredErs.length,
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
    const countDiff = b.measuredPostCount - a.measuredPostCount;
    if (countDiff !== 0) return countDiff;
    return a.key.localeCompare(b.key);
  });
}

function toHighlight(item: MeasuredPost): WeeklyPostHighlight {
  return {
    postId: item.post.id,
    trackedLinks: item.post.trackedLinks,
    signups: item.post.signups,
    leads: item.post.leads,
    qualifiedLeads: item.post.qualifiedLeads,
    orders: item.post.orders,
    revenue: item.post.revenue,
    currency: item.post.currency,
    sessions: item.post.sessions,
    keyEvents: item.post.keyEvents,
    provider: item.post.provider,
    hook: extractFirstLineHook(item.post.text),
    impressions: item.reach,
    engagements: item.engagements,
    engagementRate: item.engagementRate,
    clicks: item.clicks,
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

    const usePriorBaseline =
      baselineReaches.length >= MIN_SEGMENT_POSTS &&
      baselineErs.length >= MIN_SEGMENT_POSTS;
    const baselineMedianImpressions = usePriorBaseline
      ? median(baselineReaches)
      : median(combinedReaches);
    const baselineMedianEngagementRate = usePriorBaseline
      ? median(baselineErs)
      : median(combinedErs);
    const baselineSource: WeeklyBaselineSource = usePriorBaseline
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
            segment.weekPostCount === 0 ||
            segment.measuredPostCount < MIN_SEGMENT_POSTS ||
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
                measuredPostCount: segment.measuredPostCount,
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
              action: `Strong engagement on ${dimension} "${segment.key}". Only repeat angles with measured demand. Otherwise test a clearer offer.`,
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
                measuredPostCount: segment.measuredPostCount,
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
        (item) => item.clicks !== null && item.engagementRate !== null,
      );
      const highErZeroClicks = clickTracked.filter(
        (item) =>
          (item.engagementRate ?? 0) >= baselineMedianEngagementRate &&
          item.clicks === 0 &&
          !hasConversion(item.post),
      );
      if (
        highErZeroClicks.length >= MIN_ZERO_CLICK_POSTS &&
        highErZeroClicks.some((item) => item.inWeek)
      ) {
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
    (item) =>
      item.post.hasStats &&
      !item.post.statsError &&
      ((item.reach ?? 0) > 0 || (item.engagements ?? 0) > 0) &&
      !item.clicks &&
      !hasConversion(item.post),
  );
  const demand = allWeekPublished
    .filter((item) => item.clicks || hasConversion(item.post))
    .sort(
      (a, b) =>
        compareDemand(
          { ...a.post, clicks: a.clicks },
          { ...b.post, clicks: b.clicks },
        ) || compareHighlightsDesc(a, b),
    );
  const topWinners = demand
    .filter((item) => item.clicks)
    .slice(0, 3)
    .map(toHighlight);
  const conversionsWithoutClicks = demand
    .filter((item) => !item.clicks)
    .slice(0, 3)
    .map(toHighlight);
  const reachStandouts = [...measuredWeekPosts]
    .sort(compareHighlightsDesc)
    .slice(0, 3)
    .map(toHighlight);
  const reachStandoutIds = new Set(reachStandouts.map((item) => item.postId));
  const bottomUnderperformers = [...measuredWeekPosts]
    .filter((item) => !reachStandoutIds.has(item.post.id))
    .sort(compareHighlightsAsc)
    .slice(0, 3)
    .map(toHighlight);

  const cappedSignals = prioritizeAndCapSignals(signals, channels);

  const overallSampleStatus: WeeklySampleStatus = channels.some(
    (channel) => channel.sampleStatus === "sufficient",
  )
    ? "sufficient"
    : "insufficient_sample";
  const hasPublishingIssues = cappedSignals.some(
    (signal) => signal.code === "publishing_failures",
  );
  const hasPerformanceSignals = cappedSignals.some(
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
    signals: cappedSignals,
    topWinners,
    reachStandouts,
    conversionsWithoutClicks,
    bottomUnderperformers,
    priorExperiment: input.priorExperiment ?? null,
  };
}

function ratioDeviationFromOne(ratio: number | undefined): number {
  if (ratio === undefined || !Number.isFinite(ratio) || ratio <= 0) return 0;
  return Math.max(ratio, 1 / ratio) - 1;
}

function signalDeviationScore(signal: WeeklyDiagnosticSignal): number {
  const erDeviation = ratioDeviationFromOne(signal.metrics.erRatio);
  const reachDeviation = ratioDeviationFromOne(signal.metrics.reachRatio);
  if (erDeviation > 0 || reachDeviation > 0) {
    return Math.max(erDeviation, reachDeviation);
  }
  const channelEr = signal.metrics.channelMedianEngagementRate;
  const matchingEr = signal.metrics.matchingMedianEngagementRate;
  if (
    channelEr !== undefined &&
    channelEr > 0 &&
    matchingEr !== undefined &&
    matchingEr > 0
  ) {
    return ratioDeviationFromOne(matchingEr / channelEr);
  }
  return 0;
}

function prioritizeAndCapSignals(
  signals: readonly WeeklyDiagnosticSignal[],
  channels: readonly WeeklyChannelRollup[],
): WeeklyDiagnosticSignal[] {
  const channelSampleStatus = new Map(
    channels.map((channel) => [channel.provider, channel.sampleStatus]),
  );
  const priorityOf = (signal: WeeklyDiagnosticSignal): number => {
    if (signal.code === "publishing_failures") return 0;
    if (channelSampleStatus.get(signal.channel) === "insufficient_sample") {
      return 1;
    }
    return 2;
  };
  return [...signals]
    .sort((a, b) => {
      const priorityDiff = priorityOf(a) - priorityOf(b);
      if (priorityDiff !== 0) return priorityDiff;
      const devDiff = signalDeviationScore(b) - signalDeviationScore(a);
      if (devDiff !== 0) return devDiff;
      const channelDiff = a.channel.localeCompare(b.channel);
      if (channelDiff !== 0) return channelDiff;
      const codeDiff = a.code.localeCompare(b.code);
      if (codeDiff !== 0) return codeDiff;
      return (a.segment ?? "").localeCompare(b.segment ?? "");
    })
    .slice(0, MAX_SIGNALS);
}

function enforceCharCeiling(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const suffix = `\n${PACKET_TRUNCATION_NOTE}`;
  const budget = Math.max(0, maxChars - suffix.length);
  const sliced = text.slice(0, budget);
  const lastNewline = sliced.lastIndexOf("\n");
  const trimmed = (
    lastNewline > 0 ? sliced.slice(0, lastNewline) : sliced
  ).trimEnd();
  return `${trimmed}${suffix}`;
}

/** Extracts the most recent non-reverted prior weekly experiment from Cuso report cards. */
export function extractPriorWeeklyExperiment(
  reports: readonly CmoUpdateRecord[],
): PriorWeeklyExperiment | null {
  for (const report of reports) {
    if (report.kind !== "weekly" || !report.experiment || report.revertedAt) {
      continue;
    }
    return {
      reportId: report.id,
      date: report.at.slice(0, 10),
      verdict: report.verdict ?? null,
      experiment: report.experiment,
    };
  }
  return null;
}

/** Extracts recent non-reverted weekly experiment records newest-first for monthly strategy runs. */
export function extractWeeklyExperimentLedger(
  reports: readonly CmoUpdateRecord[],
  limit = DEFAULT_LEDGER_LIMIT,
): WeeklyExperimentLedgerEntry[] {
  const entries: WeeklyExperimentLedgerEntry[] = [];
  for (const report of reports) {
    if (report.kind !== "weekly" || !report.experiment || report.revertedAt) {
      continue;
    }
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
  const renderedSignals =
    rollup.signals.length > MAX_SIGNALS
      ? prioritizeAndCapSignals(rollup.signals, rollup.channels)
      : rollup.signals;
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
          "- adaptationGuardrails: Read the weekly-adaptation playbook before deciding changes. Change at most 2 variables this week and record experiment in report_update.",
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
    "Verify the seven days above with list_social_post_statistics before reporting. Give the owner the verdict and the evidence behind it.",
    "### Demand winners (positive clicks only)",
    ...(rollup.topWinners.length
      ? rollup.topWinners.map(formatHighlightLine)
      : ["- none"]),
    "### Attributed conversions without a recorded click",
    ...rollup.conversionsWithoutClicks.map(formatHighlightLine),
    "### Reach / conversation standouts",
    ...rollup.reachStandouts.map(formatHighlightLine),
    "Record the angle and measured outcome in report_update learnings for next week. Follow the sample guard. Prioritize revenue, qualified leads, signups, then clicks. For reach without clicks yet, improve the offer and its link before repeating a format. Unknown clicks are not zero. Sessions and generic key events do not prove a signup.",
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
                    `${clipSegmentKey(seg.key)} (n=${seg.measuredPostCount}/${seg.postCount}, medER=${formatPercent(seg.medianEngagementRate)}, ${formatRatio(seg.erRatioToChannelMedian)})`,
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
                    `${clipSegmentKey(seg.key)} (n=${seg.measuredPostCount}/${seg.postCount}, medER=${formatPercent(seg.medianEngagementRate)}, ${formatRatio(seg.erRatioToChannelMedian)})`,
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
                    `${clipSegmentKey(seg.key)} (n=${seg.measuredPostCount}/${seg.postCount}, medER=${formatPercent(seg.medianEngagementRate)}, ${formatRatio(seg.erRatioToChannelMedian)})`,
                )
                .join("; ")}`,
            );
          }
          return [summary, ...segmentLines];
        })
      : ["- none"]),
    "",
    "### Deterministic diagnostic signals",
    ...(renderedSignals.length > 0
      ? renderedSignals.map((signal) => {
          const target = signal.segment
            ? ` [${signal.dimension}:${clipSegmentKey(signal.segment)}]`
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
    "### Bottom 3 underperformers (last 7 days)",
    ...(rollup.bottomUnderperformers.length > 0
      ? rollup.bottomUnderperformers.map(formatHighlightLine)
      : ["- none"]),
  ];
  return enforceCharCeiling(lines.join("\n"), MAX_WEEKLY_PACKET_CHARS);
}

function formatHighlightLine(item: WeeklyPostHighlight): string {
  const tags = [item.format, item.pillar, item.stage]
    .filter((tag): tag is string => Boolean(tag))
    .map(clipSegmentKey)
    .join("/");
  const clicksPart =
    `, clicks=${item.clicks ?? "unknown"}${item.clicks === 0 && !hasConversion(item) ? " (reach without clicks yet)" : ""}` +
    (
      [
        "sessions",
        "keyEvents",
        "leads",
        "qualifiedLeads",
        "signups",
        "orders",
        "revenue",
        "currency",
      ] as const
    )
      .map((key) => (item[key] === undefined ? "" : `, ${key}=${item[key]}`))
      .join("") +
    (item.trackedLinks?.map((link) => ` ${link.utmContent}`).join("") ?? "");
  const tagPart = tags ? ` [${tags}]` : "";
  return `- ${item.postId} (${item.provider}${tagPart}): views=${formatNumber(item.impressions)}, reactions=${formatNumber(item.engagements)}, ER=${formatPercent(item.engagementRate)}${clicksPart} | "${item.hook}"`;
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
  return enforceCharCeiling(lines.join("\n"), MAX_MONTHLY_LEDGER_CHARS);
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

const WEEKLY_METRIC_POST_SELECT = {
  id: true,
  provider: true,
  status: true,
  publishedAt: true,
  scheduledAt: true,
  text: true,
  statistics: true,
  firstComment: true,
  createdAt: true,
  project: { select: { websiteUrl: true } },
  threadParts: { orderBy: { position: "asc" }, select: { text: true } },
  planning: true,
} as const;

/**
 * Loads the last 35 days of project SocialPosts across three bounded queries
 * (review-week published, review-week failures, and prior 28-day baseline
 * published) so full-volume accounts never truncate the 7-day review window,
 * joins strategy calendar metadata, extracts the latest non-reverted prior
 * weekly experiment, and returns the deterministic rollup + formatted packet.
 */
export async function buildWeeklyPerformancePacket(
  input: BuildWeeklyPerformancePacketInput,
  db: Prisma.TransactionClient = prisma,
): Promise<WeeklyPerformancePacket> {
  const win = reviewWindow(input.now);
  const baselineStart = new Date(win.baselineStartMs);
  const weekStart = new Date(win.weekStartMs);
  const weekEnd = new Date(win.weekEndMs);

  const [weekPublishedRows, weekFailureRows, baselinePublishedRows, reports] =
    await Promise.all([
      db.socialPost.findMany({
        where: {
          projectId: input.projectId,
          status: "PUBLISHED",
          OR: [
            {
              publishedAt: {
                gte: weekStart,
                lt: weekEnd,
              },
            },
            {
              publishedAt: null,
              scheduledAt: {
                gte: weekStart,
                lt: weekEnd,
              },
            },
          ],
        },
        orderBy: [{ publishedAt: "desc" }, { scheduledAt: "desc" }],
        take: WEEK_PUBLISHED_TAKE,
        select: WEEKLY_METRIC_POST_SELECT,
      }),
      db.socialPost.findMany({
        where: {
          projectId: input.projectId,
          status: { in: ["FAILED", "MISSED"] },
          scheduledAt: {
            gte: weekStart,
            lt: weekEnd,
          },
        },
        orderBy: [{ scheduledAt: "desc" }],
        take: WEEK_FAILURES_TAKE,
        select: WEEKLY_METRIC_POST_SELECT,
      }),
      db.socialPost.findMany({
        where: {
          projectId: input.projectId,
          status: "PUBLISHED",
          OR: [
            {
              publishedAt: {
                gte: baselineStart,
                lt: weekStart,
              },
            },
            {
              publishedAt: null,
              scheduledAt: {
                gte: baselineStart,
                lt: weekStart,
              },
            },
          ],
        },
        orderBy: [{ publishedAt: "desc" }, { scheduledAt: "desc" }],
        take: BASELINE_PUBLISHED_TAKE,
        select: WEEKLY_METRIC_POST_SELECT,
      }),
      input.reports
        ? Promise.resolve(input.reports)
        : listCmoReports(input.sokoBotId, REPORT_FETCH_LIMIT, db),
    ]);

  const dedupedPosts = new Map<string, (typeof weekPublishedRows)[number]>();
  for (const row of [
    ...weekPublishedRows,
    ...weekFailureRows,
    ...baselinePublishedRows,
  ]) {
    if (!dedupedPosts.has(row.id)) {
      dedupedPosts.set(row.id, row);
    }
  }
  const rawPosts = [...dedupedPosts.values()];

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

  const outcomes = await loadPostOutcomes(
    input.sokoBotId,
    weekPublishedRows,
    weekStart,
    new Date(weekEnd.getTime() - 1),
  );
  const posts: WeeklyMetricPostInput[] = rawPosts.map((post) => {
    const stats = parsePostMetrics(post.statistics);
    const planning = parseSocialPostPlanning(post.planning);
    const calendarEntry =
      calendarBySocialPostId.get(post.id) ??
      (planning?.id ? calendarByEntryId.get(planning.id) : undefined) ??
      calendarByEntryId.get(post.id);
    return {
      ...outcomes.get(post.id),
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
