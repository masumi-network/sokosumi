import type {
  TrendFormatArchetype,
  TrendHookType,
  TrendPlatform,
  TrendStatus,
} from "@sokosumi/soko-bot";

const DAY_MS = 24 * 3_600_000;

/** Minimum settled baseline posts required before scoring an account's breakouts. */
export const MIN_BASELINE_POSTS = 8;

/** Posts younger than 48 hours have not settled and are excluded from baseline and breakout scoring. */
export const SETTLE_AGE_MS = 48 * 3_600_000;

/** Trailing window used to build an account's median performance baseline. */
export const BASELINE_WINDOW_DAYS = 90;

/** Maximum most-recent settled posts sampled into one account's baseline (per metric mode). */
export const MAX_BASELINE_POSTS = 30;

/** Maximum post age eligible to be surfaced as a recent breakout. */
export const BREAKOUT_WINDOW_DAYS = 30;

/** Rolling window length (days) for rising-format velocity clustering. */
export const RISING_FORMAT_WINDOW_DAYS = 14;

/** Minimum independent accounts breaking out in 14d to classify a format as rising. */
export const RISING_FORMAT_MIN_UNIQUE_ACCOUNTS = 3;

/** Minimum 14d-over-prior-14d velocity required to classify a format as rising. */
export const RISING_FORMAT_MIN_VELOCITY = 1.5;

/** Minimum active days for a Meta Ad to qualify as a longevity winner on duration alone. */
export const META_AD_MIN_ACTIVE_DAYS = 30;

/** Minimum active days for a high-reach Meta Ad to qualify as an early winner. */
export const META_AD_HIGH_REACH_MIN_DAYS = 14;

/** Minimum reach for a 14+ day Meta Ad to qualify as a high-reach winner. */
export const META_AD_HIGH_REACH_FLOOR = 50_000;

/** Minimum median clamp for views-primary platforms so tiny accounts never create false multiples. */
export const VIEWS_MIN_MEDIAN = 1_000;

/** Minimum median clamp for weighted-engagement platforms (LinkedIn, Facebook, IG carousels). */
export const ENGAGEMENT_MIN_MEDIAN = 25;

/** Minimum median denominator clamp per platform (Instagram Reels uses views; carousels use ENGAGEMENT_MIN_MEDIAN). */
export const PLATFORM_MIN_MEDIAN: Readonly<Record<TrendPlatform, number>> = {
  tiktok: VIEWS_MIN_MEDIAN,
  instagram: VIEWS_MIN_MEDIAN,
  x: VIEWS_MIN_MEDIAN,
  youtube: VIEWS_MIN_MEDIAN,
  linkedin: ENGAGEMENT_MIN_MEDIAN,
  facebook: ENGAGEMENT_MIN_MEDIAN,
  meta_ads: 1,
};

/** Minimum multiple over account median required for organic breakout classification. */
export const PLATFORM_MIN_MULTIPLE: Readonly<Record<TrendPlatform, number>> = {
  tiktok: 3.0,
  instagram: 3.0,
  x: 3.0,
  youtube: 3.0,
  linkedin: 2.5,
  facebook: 2.5,
  meta_ads: 1.0,
};

/** Minimum absolute primary metric floor required for breakout classification. */
export const PLATFORM_ABSOLUTE_FLOOR: Readonly<Record<TrendPlatform, number>> =
  {
    tiktok: 5_000,
    instagram: 5_000,
    x: 5_000,
    youtube: 5_000,
    linkedin: 75,
    facebook: 75,
    meta_ads: META_AD_HIGH_REACH_FLOOR,
  };

/** Threshold overrides for Instagram carousels, slideshows, and images scored on weighted engagement. */
export const INSTAGRAM_ENGAGEMENT_MIN_MEDIAN = ENGAGEMENT_MIN_MEDIAN;
export const INSTAGRAM_ENGAGEMENT_MIN_MULTIPLE = 2.5;
export const INSTAGRAM_ENGAGEMENT_ABSOLUTE_FLOOR = 75;

/** Canonical provider post formats aligned with Trend Radar ingestion. */
export const TREND_POST_FORMATS = [
  "short_video",
  "long_video",
  "slideshow",
  "carousel",
  "image",
  "text",
  "thread",
  "ad",
] as const;

export type TrendMediaType =
  | (typeof TREND_POST_FORMATS)[number]
  | "video"
  | "reel"
  | "short"
  | "article";

export type TrendMetricMode = "views" | "weighted_engagement" | "ad_longevity";

export interface TrendPostInput {
  id?: string;
  platform: TrendPlatform;
  /** Canonical format from Trend Radar providers (`short_video`, `carousel`, etc.). */
  format?: TrendMediaType | null;
  /** Legacy alias for `format`. */
  mediaType?: TrendMediaType | null;
  publishedAt?: Date | string | number | null;
  isPinned?: boolean | null;
  caption?: string | null;
  views?: number | null;
  impressions?: number | null;
  likes?: number | null;
  comments?: number | null;
  shares?: number | null;
  saves?: number | null;
  bookmarks?: number | null;
  /** Meta Ads fields (optional; used when platform === "meta_ads"). */
  adStartedAt?: Date | string | number | null;
  adLastSeenAt?: Date | string | number | null;
  adActiveDays?: number | null;
  adReach?: number | null;
  /** Provider-normalized EU reach column on `TrendPost`. */
  adEuReach?: number | null;
  adIsActive?: boolean | null;
}

export interface TrendPostMetrics {
  metricMode: TrendMetricMode;
  primary: number;
  secondary: number;
  views: number;
  weightedEngagement: number;
  highIntentActions: number;
}

export interface MetricModeBaseline {
  count: number;
  medianPrimary: number;
  medianSecondary: number;
}

export interface AccountBaseline {
  status: "ready" | "insufficient";
  baselinePostCount: number;
  medianPrimary: number;
  medianSecondary: number;
  /** Optional per-mode medians so mixed Instagram accounts compare Reels to Reels and Carousels to Carousels. */
  byMetricMode?: Partial<Record<TrendMetricMode, MetricModeBaseline>>;
}

export type TrendDisqualifyReason =
  | "pinned_post"
  | "missing_published_at"
  | "unsettled"
  | "outside_breakout_window"
  | "engagement_bait"
  | "insufficient_baseline"
  | "below_absolute_floor"
  | "below_multiple_threshold"
  | "missing_ad_duration"
  | "below_meta_ad_threshold";

export interface TrendPostScore {
  platform: TrendPlatform;
  metricMode: TrendMetricMode;
  primaryMetric: number;
  secondaryMetric: number;
  primaryMultiple: number;
  secondaryMultiple: number;
  breakoutScore: number;
  isBreakout: boolean;
  disqualifyReason: TrendDisqualifyReason | null;
}

export interface TrendPatternObservation {
  nicheKey: string;
  platform: TrendPlatform;
  formatArchetype: TrendFormatArchetype;
  hookType: TrendHookType;
  accountKey: string;
  observedAt: Date | string | number;
  breakoutScore?: number | null;
  isNonRepeatableNoise?: boolean | null;
}

export interface RisingFormatCluster {
  nicheKey: string;
  platform: TrendPlatform;
  formatArchetype: TrendFormatArchetype;
  hookType: TrendHookType;
  uniqueAccounts: number;
  breakoutCountLast14d: number;
  breakoutCountPrev14d: number;
  velocity: number;
  medianBreakoutScore: number;
  trendStatus: TrendStatus;
}

function cleanCount(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return value;
}

function toTimestampMs(
  value: Date | string | number | null | undefined,
): number | null {
  if (value == null) return null;
  const ms =
    value instanceof Date
      ? value.getTime()
      : typeof value === "number"
        ? value
        : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

/** Pure median over finite numbers; returns 0 when empty. */
export function median(values: readonly number[]): number {
  const clean = values
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b);
  if (clean.length === 0) return 0;
  const mid = Math.floor(clean.length / 2);
  const midValue = clean[mid] ?? 0;
  if (clean.length % 2 === 1) return midValue;
  const prevValue = clean[mid - 1] ?? 0;
  return (prevValue + midValue) / 2;
}

function isInstagramEngagementFormat(
  post: Pick<TrendPostInput, "platform" | "format" | "mediaType">,
  views: number,
  weightedEngagement: number,
): boolean {
  if (post.platform !== "instagram") return false;
  const kind = post.format ?? post.mediaType ?? null;
  if (kind === "carousel" || kind === "slideshow" || kind === "image") {
    return true;
  }
  if (
    kind === "short_video" ||
    kind === "long_video" ||
    kind === "reel" ||
    kind === "video" ||
    kind === "short"
  ) {
    return false;
  }
  return views === 0 && weightedEngagement > 0;
}

function resolveAdActiveDays(post: TrendPostInput, nowMs: number): number {
  if (
    typeof post.adActiveDays === "number" &&
    Number.isFinite(post.adActiveDays) &&
    post.adActiveDays > 0
  ) {
    return post.adActiveDays;
  }
  const startMs =
    toTimestampMs(post.adStartedAt) ?? toTimestampMs(post.publishedAt);
  if (startMs === null) return 0;
  const endMs = toTimestampMs(post.adLastSeenAt) ?? nowMs;
  if (endMs <= startMs) return 0;
  return (endMs - startMs) / DAY_MS;
}

function resolveMetaAdLastSeenMs(
  post: TrendPostInput,
  activeDays: number,
): number | null {
  const explicitLastSeen = toTimestampMs(post.adLastSeenAt);
  if (explicitLastSeen !== null) return explicitLastSeen;

  const startMs =
    toTimestampMs(post.adStartedAt) ?? toTimestampMs(post.publishedAt);
  if (startMs !== null && activeDays > 0) {
    return startMs + activeDays * DAY_MS;
  }

  if (post.adIsActive === false) {
    return toTimestampMs(post.publishedAt);
  }
  return null;
}

/**
 * Computes sanitized primary and secondary metrics for one post across all
 * supported platforms (views-primary vs weighted-engagement vs Meta Ads).
 */
export function computePostMetrics(
  post: TrendPostInput,
  now: Date = new Date(),
): TrendPostMetrics {
  const views = cleanCount(post.views) || cleanCount(post.impressions);
  const likes = cleanCount(post.likes);
  const comments = cleanCount(post.comments);
  const shares = cleanCount(post.shares);
  const saves = cleanCount(post.saves);
  const bookmarks = cleanCount(post.bookmarks);
  const weightedEngagement =
    likes + 3 * comments + 5 * shares + 4 * (saves + bookmarks);
  const highIntentActions = comments + shares + saves + bookmarks;

  if (post.platform === "meta_ads") {
    const activeDays = resolveAdActiveDays(post, now.getTime());
    const reach =
      cleanCount(post.adReach) || cleanCount(post.adEuReach) || views;
    return {
      metricMode: "ad_longevity",
      primary: round2(activeDays),
      secondary: reach,
      views,
      weightedEngagement,
      highIntentActions,
    };
  }

  const useWeightedEngagement =
    post.platform === "linkedin" ||
    post.platform === "facebook" ||
    isInstagramEngagementFormat(post, views, weightedEngagement);

  if (useWeightedEngagement) {
    return {
      metricMode: "weighted_engagement",
      primary: weightedEngagement,
      secondary: highIntentActions,
      views,
      weightedEngagement,
      highIntentActions,
    };
  }

  return {
    metricMode: "views",
    primary: views,
    secondary: weightedEngagement,
    views,
    weightedEngagement,
    highIntentActions,
  };
}

/**
 * Builds an account's host-median baseline from settled (>= 48h), non-pinned
 * posts published within the last 90 days. Groups posts by metric mode BEFORE
 * applying the 30-post cap so Reel-heavy Instagram accounts do not starve
 * Carousel baselines.
 */
export function computeAccountBaseline(
  posts: readonly TrendPostInput[],
  platform: TrendPlatform,
  now: Date = new Date(),
): AccountBaseline {
  const nowMs = now.getTime();
  const maxAgeMs = BASELINE_WINDOW_DAYS * DAY_MS;

  const allEligible = posts
    .filter((post) => post.platform === platform && !post.isPinned)
    .map((post) => ({
      post,
      publishedMs:
        platform === "meta_ads"
          ? (toTimestampMs(post.adStartedAt) ?? toTimestampMs(post.publishedAt))
          : toTimestampMs(post.publishedAt),
    }))
    .filter((entry): entry is { post: TrendPostInput; publishedMs: number } => {
      if (entry.publishedMs === null) return false;
      const ageMs = nowMs - entry.publishedMs;
      if (platform === "meta_ads") {
        return ageMs >= 0 && ageMs <= maxAgeMs;
      }
      return ageMs >= SETTLE_AGE_MS && ageMs <= maxAgeMs;
    })
    .sort((a, b) => b.publishedMs - a.publishedMs)
    .map((entry) => computePostMetrics(entry.post, now));

  const byMetricMode: Partial<Record<TrendMetricMode, MetricModeBaseline>> = {};
  for (const mode of [
    "views",
    "weighted_engagement",
    "ad_longevity",
  ] as const) {
    const group = allEligible
      .filter((item) => item.metricMode === mode)
      .slice(0, MAX_BASELINE_POSTS);
    if (group.length > 0) {
      byMetricMode[mode] = {
        count: group.length,
        medianPrimary: round2(median(group.map((item) => item.primary))),
        medianSecondary: round2(median(group.map((item) => item.secondary))),
      };
    }
  }

  const topEligible = allEligible.slice(0, MAX_BASELINE_POSTS);
  const anyModeReady = Object.values(byMetricMode).some(
    (entry) => entry !== undefined && entry.count >= MIN_BASELINE_POSTS,
  );

  return {
    status: platform === "meta_ads" || anyModeReady ? "ready" : "insufficient",
    baselinePostCount: topEligible.length,
    medianPrimary: round2(median(topEligible.map((item) => item.primary))),
    medianSecondary: round2(median(topEligible.map((item) => item.secondary))),
    byMetricMode,
  };
}

const BAIT_MAX_SCAN_CHARS = 4_000;

const BAIT_GIVEAWAY_WORD = /\b(?:giveaway|raffle|sweepstakes)\b/;
const BAIT_GIVEAWAY_ACTION =
  /\b(?:enter|win|follow|tag|comment|repost|retweet|share)\b/;
const BAIT_TO_WIN =
  /\b(?:enter|comment|repost|retweet|share|follow|dm)\b[^.!?\n]{0,40}\bto win\b/;
const BAIT_CHANCE_TO_WIN = /\b(?:chance to win|win a free)\b/;
const BAIT_GIVING_AWAY =
  /\bgiving away\b[^.!?\n]{0,50}\b(?:follow|tag|comment|enter|repost|retweet)\b/;
const BAIT_TAG_FRIENDS =
  /\btag\s+(?:a|\d{1,2}|two|three|four|five|your)\s+(?:friends?|people|someone|buddies)\b/;
const BAIT_COMMENT_KEYWORD =
  /\bcomment\s+["'\u201c\u201d]?[a-z0-9_-]{1,20}["'\u201c\u201d]?\s+(?:below\s+)?(?:to\s+(?:get|win|receive|enter|unlock)|and\s+i(?:'ll|\s+will)\s+(?:dm|send))\b/;
const BAIT_MULTI_ACTION_WIN =
  /\b(?:follow|like)\s*(?:,|\+|and|&)\s*(?:like|comment|repost|retweet|share)\b[^.!?\n]{0,30}\b(?:to\s+(?:enter|win)|giveaway)\b/;

/**
 * Deterministic linear-time heuristic flagging giveaway and comment-bait spam.
 * Scans a bounded normalized prefix with non-backtracking patterns (zero ReDoS).
 */
export function isLikelyEngagementBait(
  caption: string | null | undefined,
): boolean {
  if (!caption) return false;
  const text = caption
    .slice(0, BAIT_MAX_SCAN_CHARS)
    .toLowerCase()
    .replace(/\s+/g, " ");

  if (BAIT_GIVEAWAY_WORD.test(text) && BAIT_GIVEAWAY_ACTION.test(text)) {
    return true;
  }
  return (
    BAIT_TO_WIN.test(text) ||
    BAIT_CHANCE_TO_WIN.test(text) ||
    BAIT_GIVING_AWAY.test(text) ||
    BAIT_TAG_FRIENDS.test(text) ||
    BAIT_COMMENT_KEYWORD.test(text) ||
    BAIT_MULTI_ACTION_WIN.test(text)
  );
}

function thresholdsFor(
  platform: TrendPlatform,
  metricMode: TrendMetricMode,
): { minMedian: number; minMultiple: number; absoluteFloor: number } {
  if (platform === "instagram" && metricMode === "weighted_engagement") {
    return {
      minMedian: INSTAGRAM_ENGAGEMENT_MIN_MEDIAN,
      minMultiple: INSTAGRAM_ENGAGEMENT_MIN_MULTIPLE,
      absoluteFloor: INSTAGRAM_ENGAGEMENT_ABSOLUTE_FLOOR,
    };
  }
  return {
    minMedian: PLATFORM_MIN_MEDIAN[platform],
    minMultiple: PLATFORM_MIN_MULTIPLE[platform],
    absoluteFloor: PLATFORM_ABSOLUTE_FLOOR[platform],
  };
}

function resolveBaselineForMode(
  baseline: AccountBaseline,
  metricMode: TrendMetricMode,
): { ready: boolean; medianPrimary: number; medianSecondary: number } {
  if (baseline.status !== "ready") {
    return { ready: false, medianPrimary: 0, medianSecondary: 0 };
  }
  const byMode = baseline.byMetricMode;
  if (!byMode) {
    return {
      ready: true,
      medianPrimary: cleanCount(baseline.medianPrimary),
      medianSecondary: cleanCount(baseline.medianSecondary),
    };
  }
  // Never fall back across metric modes (e.g. scoring a Carousel against a Reels views median).
  const modeEntry = byMode[metricMode];
  if (!modeEntry || modeEntry.count < MIN_BASELINE_POSTS) {
    return { ready: false, medianPrimary: 0, medianSecondary: 0 };
  }
  return {
    ready: true,
    medianPrimary: cleanCount(modeEntry.medianPrimary),
    medianSecondary: cleanCount(modeEntry.medianSecondary),
  };
}

function scoreMetaAd(
  post: TrendPostInput,
  metrics: TrendPostMetrics,
  now: Date,
): TrendPostScore {
  const activeDays = metrics.primary;
  const reach = metrics.secondary;
  const primaryMultiple = round2(activeDays / META_AD_MIN_ACTIVE_DAYS);
  const secondaryMultiple = round2(reach / META_AD_HIGH_REACH_FLOOR);

  const reject = (disqualifyReason: TrendDisqualifyReason): TrendPostScore => ({
    platform: post.platform,
    metricMode: metrics.metricMode,
    primaryMetric: activeDays,
    secondaryMetric: reach,
    primaryMultiple,
    secondaryMultiple,
    breakoutScore: 0,
    isBreakout: false,
    disqualifyReason,
  });

  if (isLikelyEngagementBait(post.caption)) return reject("engagement_bait");
  if (activeDays <= 0) return reject("missing_ad_duration");

  const lastSeenMs = resolveMetaAdLastSeenMs(post, activeDays);
  if (
    lastSeenMs !== null &&
    now.getTime() - lastSeenMs > BREAKOUT_WINDOW_DAYS * DAY_MS
  ) {
    return reject("outside_breakout_window");
  }

  const isLongRunning = activeDays >= META_AD_MIN_ACTIVE_DAYS;
  const isHighReachWinner =
    activeDays >= META_AD_HIGH_REACH_MIN_DAYS &&
    reach >= META_AD_HIGH_REACH_FLOOR;

  if (!isLongRunning && !isHighReachWinner) {
    return reject("below_meta_ad_threshold");
  }

  const longevityFactor = Math.max(activeDays / META_AD_MIN_ACTIVE_DAYS, 1);
  const reachBonus =
    reach > 0 ? Math.min(reach / META_AD_HIGH_REACH_FLOOR, 5) : 0;
  return {
    platform: post.platform,
    metricMode: metrics.metricMode,
    primaryMetric: activeDays,
    secondaryMetric: reach,
    primaryMultiple,
    secondaryMultiple,
    breakoutScore: round2(longevityFactor * 3 + reachBonus),
    isBreakout: true,
    disqualifyReason: null,
  };
}

/**
 * Scores one post against its account's host-median baseline (or Meta Ads
 * longevity and recency rules when `platform === "meta_ads"`).
 */
export function scoreTrendPost(
  post: TrendPostInput,
  baseline: AccountBaseline,
  now: Date = new Date(),
): TrendPostScore {
  const metrics = computePostMetrics(post, now);
  if (post.platform === "meta_ads") {
    return scoreMetaAd(post, metrics, now);
  }

  const thresholds = thresholdsFor(post.platform, metrics.metricMode);
  const modeBaseline = resolveBaselineForMode(baseline, metrics.metricMode);
  const primaryDenominator = Math.max(
    modeBaseline.medianPrimary,
    thresholds.minMedian,
  );
  const secondaryDenominator = Math.max(modeBaseline.medianSecondary, 1);
  const primaryMultiple = round2(metrics.primary / primaryDenominator);
  const secondaryMultiple =
    metrics.secondary > 0
      ? round2(metrics.secondary / secondaryDenominator)
      : 0;

  const reject = (disqualifyReason: TrendDisqualifyReason): TrendPostScore => ({
    platform: post.platform,
    metricMode: metrics.metricMode,
    primaryMetric: metrics.primary,
    secondaryMetric: metrics.secondary,
    primaryMultiple,
    secondaryMultiple,
    breakoutScore: 0,
    isBreakout: false,
    disqualifyReason,
  });

  if (post.isPinned) return reject("pinned_post");

  const publishedMs = toTimestampMs(post.publishedAt);
  if (publishedMs === null) return reject("missing_published_at");

  const ageMs = now.getTime() - publishedMs;
  if (ageMs < SETTLE_AGE_MS) return reject("unsettled");
  if (ageMs > BREAKOUT_WINDOW_DAYS * DAY_MS) {
    return reject("outside_breakout_window");
  }

  if (isLikelyEngagementBait(post.caption)) return reject("engagement_bait");
  if (!modeBaseline.ready) return reject("insufficient_baseline");
  if (metrics.primary < thresholds.absoluteFloor) {
    return reject("below_absolute_floor");
  }
  if (primaryMultiple < thresholds.minMultiple) {
    return reject("below_multiple_threshold");
  }

  const cappedSecondary = Math.min(secondaryMultiple, primaryMultiple * 2);
  const breakoutScore = round2(primaryMultiple * 0.75 + cappedSecondary * 0.25);
  return {
    platform: post.platform,
    metricMode: metrics.metricMode,
    primaryMetric: metrics.primary,
    secondaryMetric: metrics.secondary,
    primaryMultiple,
    secondaryMultiple,
    breakoutScore,
    isBreakout: true,
    disqualifyReason: null,
  };
}

const STATUS_RANK: Readonly<Record<TrendStatus, number>> = {
  rising: 0,
  steady: 1,
  emerging: 2,
};

/**
 * Clusters non-noise breakout patterns by normalized `(nicheKey, platform, formatArchetype, hookType)`
 * over the trailing 14 days versus the prior 14 days to detect rising formats.
 */
export function detectRisingFormats(
  patterns: readonly TrendPatternObservation[],
  now: Date = new Date(),
): RisingFormatCluster[] {
  const nowMs = now.getTime();
  const windowMs = RISING_FORMAT_WINDOW_DAYS * DAY_MS;
  const maxWindowMs = windowMs * 2;

  type Acc = {
    nicheKey: string;
    platform: TrendPlatform;
    formatArchetype: TrendFormatArchetype;
    hookType: TrendHookType;
    last14dAccounts: Set<string>;
    breakoutCountLast14d: number;
    breakoutCountPrev14d: number;
    scoresLast14d: number[];
  };

  const buckets = new Map<string, Acc>();

  for (const item of patterns) {
    if (item.isNonRepeatableNoise === true) continue;
    const nicheKey = item.nicheKey.trim().toLowerCase();
    const accountKey = item.accountKey.trim().toLowerCase();
    if (!nicheKey || !accountKey) continue;

    const observedMs = toTimestampMs(item.observedAt);
    if (observedMs === null) continue;
    const ageMs = nowMs - observedMs;
    if (ageMs < 0 || ageMs > maxWindowMs) continue;

    const key = `${nicheKey}\0${item.platform}\0${item.formatArchetype}\0${item.hookType}`;
    let acc = buckets.get(key);
    if (!acc) {
      acc = {
        nicheKey,
        platform: item.platform,
        formatArchetype: item.formatArchetype,
        hookType: item.hookType,
        last14dAccounts: new Set<string>(),
        breakoutCountLast14d: 0,
        breakoutCountPrev14d: 0,
        scoresLast14d: [],
      };
      buckets.set(key, acc);
    }

    if (ageMs <= windowMs) {
      acc.breakoutCountLast14d += 1;
      acc.last14dAccounts.add(accountKey);
      const score = cleanCount(item.breakoutScore);
      if (score > 0) acc.scoresLast14d.push(score);
    } else {
      acc.breakoutCountPrev14d += 1;
    }
  }

  const results: RisingFormatCluster[] = [];
  for (const acc of buckets.values()) {
    if (acc.breakoutCountLast14d === 0) continue;
    const uniqueAccounts = acc.last14dAccounts.size;
    const velocity = round2(
      acc.breakoutCountLast14d / Math.max(acc.breakoutCountPrev14d, 1),
    );
    const trendStatus: TrendStatus =
      uniqueAccounts >= RISING_FORMAT_MIN_UNIQUE_ACCOUNTS &&
      velocity >= RISING_FORMAT_MIN_VELOCITY
        ? "rising"
        : acc.breakoutCountPrev14d > 0 ||
            uniqueAccounts >= RISING_FORMAT_MIN_UNIQUE_ACCOUNTS
          ? "steady"
          : "emerging";

    results.push({
      nicheKey: acc.nicheKey,
      platform: acc.platform,
      formatArchetype: acc.formatArchetype,
      hookType: acc.hookType,
      uniqueAccounts,
      breakoutCountLast14d: acc.breakoutCountLast14d,
      breakoutCountPrev14d: acc.breakoutCountPrev14d,
      velocity,
      medianBreakoutScore: round2(median(acc.scoresLast14d)),
      trendStatus,
    });
  }

  return results.sort(
    (a, b) =>
      STATUS_RANK[a.trendStatus] - STATUS_RANK[b.trendStatus] ||
      b.velocity - a.velocity ||
      b.uniqueAccounts - a.uniqueAccounts ||
      b.breakoutCountLast14d - a.breakoutCountLast14d ||
      a.nicheKey.localeCompare(b.nicheKey) ||
      a.platform.localeCompare(b.platform) ||
      a.formatArchetype.localeCompare(b.formatArchetype) ||
      a.hookType.localeCompare(b.hookType),
  );
}
