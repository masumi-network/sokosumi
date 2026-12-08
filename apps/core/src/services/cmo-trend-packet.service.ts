import { normalizeCmoChannelKey, type TrendPlatform } from "@sokosumi/soko-bot";
import { GLOBAL_TREND_NICHE_KEY } from "@/lib/trends/global-seeds";
import type { RisingFormatCluster } from "@/lib/trends/scoring";
import {
  listProjectBreakouts,
  listProjectRisingFormats,
  type ProjectTrendBreakoutDto,
} from "@/services/trend-query.service";
import { isTrendPlatformKey } from "@/services/trend-shared";

/** Hard character cap for the monthly strategy "What's Working Right Now" packet. */
export const MONTHLY_TREND_PACKET_MAX_CHARS = 4_000;

/** Hard character cap for the weekly review "This Week's Trend Signals" packet. */
export const WEEKLY_TREND_PACKET_MAX_CHARS = 2_500;

/** Hard character cap for the daily run "Breaking Formats (last 72h)" packet. */
export const DAILY_TREND_PACKET_MAX_CHARS = 1_800;

/** Hard character cap for one channel's writer trend guidance block. */
export const CHANNEL_WRITER_TREND_MAX_CHARS = 900;

const MONTHLY_WINDOW_DAYS = 28;
const MONTHLY_BREAKOUT_LIMIT = 12;
const MONTHLY_RISING_LIMIT = 8;
const WEEKLY_WINDOW_DAYS = 7;
const WEEKLY_BREAKOUT_LIMIT = 5;
const WEEKLY_RISING_LIMIT = 5;
const DAILY_WINDOW_DAYS = 3;
const DAILY_BREAKOUT_LIMIT = 5;
const WRITER_WINDOW_DAYS = 28;
const WRITER_BREAKOUT_QUERY_LIMIT = 24;
const WRITER_RISING_QUERY_LIMIT = 16;
const WRITER_MAX_ITEMS_PER_CHANNEL = 3;

const TREND_PACKET_TRUNCATION_NOTE =
  "... (truncated to fit prompt budget; call read_trend_breakouts for more)";

export interface TrendBeatPacketResult {
  markdown: string;
  breakoutCount: number;
  risingFormatCount: number;
}

function sanitizeText(value: string): string {
  return value.replaceAll("\u0000", "").toWellFormed();
}

function cleanInline(value: string, maxChars: number): string {
  const normalized = sanitizeText(value).replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized
    .slice(0, Math.max(0, maxChars - 3))
    .toWellFormed()
    .trimEnd()}...`;
}

function formatNumber(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "n/a";
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function enforceCharCeiling(text: string, maxChars: number): string {
  const safeText = sanitizeText(text);
  if (safeText.length <= maxChars) return safeText;
  const suffix = `\n${TREND_PACKET_TRUNCATION_NOTE}`;
  const budget = Math.max(0, maxChars - suffix.length);
  const sliced = safeText.slice(0, budget).toWellFormed();
  const lastNewline = sliced.lastIndexOf("\n");
  const trimmed = (
    lastNewline > 0 ? sliced.slice(0, lastNewline) : sliced
  ).trimEnd();
  return `${trimmed}${suffix}`;
}

function structuredNonNoiseBreakouts(
  breakouts: readonly ProjectTrendBreakoutDto[],
): Array<
  ProjectTrendBreakoutDto & {
    pattern: NonNullable<ProjectTrendBreakoutDto["pattern"]>;
  }
> {
  const result: Array<
    ProjectTrendBreakoutDto & {
      pattern: NonNullable<ProjectTrendBreakoutDto["pattern"]>;
    }
  > = [];
  for (const item of breakouts) {
    if (!item.pattern || item.pattern.isNonRepeatableNoise) continue;
    result.push({ ...item, pattern: item.pattern });
  }
  return result;
}

function formatRisingFormatLine(cluster: RisingFormatCluster): string {
  const scopeLabel =
    cluster.nicheKey === GLOBAL_TREND_NICHE_KEY
      ? "across networks"
      : "in your market";
  return `- ${cluster.platform} (${scopeLabel}) | ${cluster.formatArchetype} + ${cluster.hookType} (${cluster.trendStatus}, ${cluster.uniqueAccounts} accounts, ${cluster.breakoutCountLast14d} breakouts in 14d vs ${cluster.breakoutCountPrev14d} prior, velocity ${formatNumber(cluster.velocity)}x, median score ${formatNumber(cluster.medianBreakoutScore)})`;
}

function breakoutScopeTag(item: ProjectTrendBreakoutDto): string {
  return item.sourceScope === "global_platform" ? "global" : "market";
}

/**
 * Formats the bounded monthly "What's Working Right Now" section from structured
 * breakout patterns and cross-account rising formats. Never includes raw post
 * captions or transcripts. Returns an empty string when there are no signals.
 */
export function formatMonthlyTrendPacket(input: {
  breakouts: readonly ProjectTrendBreakoutDto[];
  risingFormats: readonly RisingFormatCluster[];
}): string {
  const structured = structuredNonNoiseBreakouts(input.breakouts).slice(
    0,
    MONTHLY_BREAKOUT_LIMIT,
  );
  const rising = input.risingFormats.slice(0, MONTHLY_RISING_LIMIT);
  if (structured.length === 0 && rising.length === 0) return "";

  const lines: string[] = [
    "## What's Working Right Now",
    "- guidance: Read the trend-adaptation playbook before adapting any structure. Borrow opening hooks, beat pacing, and visual mechanics only; never copy another brand's claims, stories, or phrasing.",
  ];

  if (rising.length > 0) {
    lines.push("", "### Rising formats across accounts");
    for (const cluster of rising) {
      lines.push(formatRisingFormatLine(cluster));
    }
  }

  if (structured.length > 0) {
    lines.push("", "### Top breakout structures");
    for (const item of structured) {
      const { pattern } = item;
      const multipleText =
        item.platform === "meta_ads" && item.adActiveDays
          ? `${item.adActiveDays}d active ad`
          : `${formatNumber(item.primaryMultiple)}x baseline`;
      const steps = pattern.structureSteps
        .slice(0, 4)
        .map((step) => cleanInline(step, 70))
        .join(" -> ");
      lines.push(
        `- [${item.platform} · ${breakoutScopeTag(item)}] @${cleanInline(item.account.canonicalHandle, 48)} (${multipleText}, score ${formatNumber(item.breakoutScore)}): ${cleanInline(pattern.patternTitle, 110)}`,
        `  - hook (${pattern.hookType}): ${cleanInline(pattern.hookTemplate, 150)}`,
        `  - format (${pattern.formatArchetype}): ${steps}`,
        `  - visual: ${cleanInline(pattern.visualMechanics, 120)} | cta: ${cleanInline(pattern.ctaMechanism, 100)}`,
      );
    }
  }

  return enforceCharCeiling(lines.join("\n"), MONTHLY_TREND_PACKET_MAX_CHARS);
}

/**
 * Formats the compact weekly "This Week's Trend Signals" section (top 3-5 recent
 * breakouts and rising formats). Never includes raw post captions or transcripts.
 * Returns an empty string when there are no signals.
 */
export function formatWeeklyTrendPacket(input: {
  breakouts: readonly ProjectTrendBreakoutDto[];
  risingFormats: readonly RisingFormatCluster[];
}): string {
  const structured = structuredNonNoiseBreakouts(input.breakouts).slice(
    0,
    WEEKLY_BREAKOUT_LIMIT,
  );
  const rising = input.risingFormats.slice(0, WEEKLY_RISING_LIMIT);
  if (structured.length === 0 && rising.length === 0) return "";

  const lines: string[] = [
    "## This Week's Trend Signals",
    "- guidance: Read the trend-adaptation playbook before testing a new structure. Keep weekly changes focused so you can tell what moved the numbers, and note whether trend-adapted pieces outperformed baseline pieces.",
  ];

  if (rising.length > 0) {
    lines.push("", "### Rising formats");
    for (const cluster of rising) {
      lines.push(formatRisingFormatLine(cluster));
    }
  }

  if (structured.length > 0) {
    lines.push("", "### Recent breakouts (last 7 days)");
    for (const item of structured) {
      const { pattern } = item;
      const multipleText =
        item.platform === "meta_ads" && item.adActiveDays
          ? `${item.adActiveDays}d active ad`
          : `${formatNumber(item.primaryMultiple)}x baseline`;
      lines.push(
        `- [${item.platform} · ${breakoutScopeTag(item)}] @${cleanInline(item.account.canonicalHandle, 48)} (${multipleText}): ${cleanInline(pattern.patternTitle, 100)} (${pattern.formatArchetype} / ${pattern.hookType})`,
        `  - hook: ${cleanInline(pattern.hookTemplate, 130)} | cta: ${cleanInline(pattern.ctaMechanism, 90)}`,
      );
    }
  }

  return enforceCharCeiling(lines.join("\n"), WEEKLY_TREND_PACKET_MAX_CHARS);
}

/**
 * Formats the compact daily "Breaking Formats (last 72h)" section for
 * `cmo-daily-run`. Evaluates fresh global and market breakouts under the same
 * strict relevance bar as news and caps swaps at one upcoming piece in the next
 * 48 hours. Never includes raw post captions or transcripts.
 */
export function formatDailyTrendPacket(input: {
  breakouts: readonly ProjectTrendBreakoutDto[];
}): string {
  const structured = structuredNonNoiseBreakouts(input.breakouts).slice(
    0,
    DAILY_BREAKOUT_LIMIT,
  );
  if (structured.length === 0) return "";

  const lines: string[] = [
    "## Breaking Formats (last 72h)",
    "- guidance: Read the trend-adaptation playbook before adapting a breaking format. Score candidates with the same relevance bar as the news check (fit with this buyer, fresh brand angle, authority in the Brand Brain) and skip off-brand or cringe memes. Swap at most 1 upcoming draft in the next 48 hours via save_strategy part pieces when a format genuinely fits; most days swap nothing.",
  ];

  for (const item of structured) {
    const { pattern } = item;
    const multipleText =
      item.platform === "meta_ads" && item.adActiveDays
        ? `${item.adActiveDays}d active ad`
        : `${formatNumber(item.primaryMultiple)}x baseline`;
    lines.push(
      `- [${item.platform} · ${breakoutScopeTag(item)}] @${cleanInline(item.account.canonicalHandle, 40)} (${multipleText}): ${cleanInline(pattern.patternTitle, 95)} (${pattern.formatArchetype} / ${pattern.hookType})`,
      `  - hook: ${cleanInline(pattern.hookTemplate, 125)} | visual: ${cleanInline(pattern.visualMechanics, 95)}`,
    );
  }

  return enforceCharCeiling(lines.join("\n"), DAILY_TREND_PACKET_MAX_CHARS);
}

/**
 * Formats compact, per-channel trend format guidance for `write_month_pieces`
 * chunks. Never includes raw captions or transcripts.
 */
export function formatChannelWriterTrendGuidance(input: {
  platform: TrendPlatform;
  breakouts: readonly ProjectTrendBreakoutDto[];
  risingFormats: readonly RisingFormatCluster[];
}): string {
  const structured = structuredNonNoiseBreakouts(input.breakouts)
    .filter((item) => item.platform === input.platform)
    .slice(0, WRITER_MAX_ITEMS_PER_CHANNEL);
  const rising = input.risingFormats
    .filter((cluster) => cluster.platform === input.platform)
    .slice(0, 2);

  if (structured.length === 0 && rising.length === 0) return "";

  const lines: string[] = [
    `Proven formats working right now on ${input.platform} (borrow opening hooks, beat pacing, and visual mechanics in this brand's own voice and proof; never copy another brand's claims or phrasing):`,
  ];

  for (const cluster of rising) {
    const scopeLabel =
      cluster.nicheKey === GLOBAL_TREND_NICHE_KEY
        ? "across networks"
        : "in your market";
    lines.push(
      `- Rising format (${scopeLabel}): ${cluster.formatArchetype} + ${cluster.hookType} (${cluster.uniqueAccounts} accounts, ${formatNumber(cluster.velocity)}x velocity)`,
    );
  }

  for (const item of structured) {
    const { pattern } = item;
    const multipleText =
      item.platform === "meta_ads" && item.adActiveDays
        ? `${item.adActiveDays}d active ad`
        : `${formatNumber(item.primaryMultiple)}x baseline`;
    const steps = pattern.structureSteps
      .slice(0, 3)
      .map((step) => cleanInline(step, 55))
      .join(" -> ");
    lines.push(
      `- Breakout (${breakoutScopeTag(item)}, ${multipleText}): ${cleanInline(pattern.patternTitle, 85)} | hook (${pattern.hookType}): ${cleanInline(pattern.hookTemplate, 110)}${steps ? ` | steps: ${steps}` : ""} | visual: ${cleanInline(pattern.visualMechanics, 85)}`,
    );
  }

  return enforceCharCeiling(lines.join("\n"), CHANNEL_WRITER_TREND_MAX_CHARS);
}

export async function buildDailyTrendPacket(input: {
  projectId: string;
  now?: Date;
}): Promise<TrendBeatPacketResult> {
  const now = input.now ?? new Date();
  const breakouts = await listProjectBreakouts(input.projectId, {
    windowDays: DAILY_WINDOW_DAYS,
    includeNichePeers: true,
    requirePattern: true,
    limit: DAILY_BREAKOUT_LIMIT,
    now,
  });
  const structured = structuredNonNoiseBreakouts(breakouts);
  return {
    markdown: formatDailyTrendPacket({ breakouts: structured }),
    breakoutCount: structured.length,
    risingFormatCount: 0,
  };
}

/**
 * Builds a per-channel map (`normalizeCmoChannelKey(channel)` -> compact writer
 * trend guidance) in a single pair of queries for `write_month_pieces`.
 */
export async function buildChannelTrendFormatMap(input: {
  projectId: string;
  channels: readonly string[];
  now?: Date;
}): Promise<Map<string, string>> {
  const platforms = new Set<TrendPlatform>();
  for (const channel of input.channels) {
    const key = normalizeCmoChannelKey(channel);
    if (isTrendPlatformKey(key)) {
      platforms.add(key);
    }
  }
  const result = new Map<string, string>();
  if (platforms.size === 0) return result;

  const now = input.now ?? new Date();
  const [breakouts, risingFormats] = await Promise.all([
    listProjectBreakouts(input.projectId, {
      windowDays: WRITER_WINDOW_DAYS,
      includeNichePeers: true,
      requirePattern: true,
      limit: WRITER_BREAKOUT_QUERY_LIMIT,
      now,
    }),
    listProjectRisingFormats(input.projectId, {
      includeNichePeers: true,
      limit: WRITER_RISING_QUERY_LIMIT,
      now,
    }),
  ]);

  for (const platform of platforms) {
    const guidance = formatChannelWriterTrendGuidance({
      platform,
      breakouts,
      risingFormats,
    });
    if (guidance) {
      result.set(platform, guidance);
    }
  }
  return result;
}

/**
 * Extracts compact live Trend Radar format labels per platform so the month
 * planner can dynamically bind `trend_adapted` slots without hardcoding trends.
 */
export async function buildMonthSlotTrendFormats(input: {
  projectId: string;
  channels: readonly string[];
  now?: Date;
}): Promise<Array<{ platform: string; label: string }>> {
  const platforms = new Set<TrendPlatform>();
  for (const channel of input.channels) {
    const key = normalizeCmoChannelKey(channel);
    if (isTrendPlatformKey(key)) {
      platforms.add(key);
    }
  }
  if (platforms.size === 0) return [];

  const now = input.now ?? new Date();
  const [breakouts, risingFormats] = await Promise.all([
    listProjectBreakouts(input.projectId, {
      windowDays: WRITER_WINDOW_DAYS,
      includeNichePeers: true,
      requirePattern: true,
      limit: WRITER_BREAKOUT_QUERY_LIMIT,
      now,
    }),
    listProjectRisingFormats(input.projectId, {
      includeNichePeers: true,
      limit: WRITER_RISING_QUERY_LIMIT,
      now,
    }),
  ]);

  const structured = structuredNonNoiseBreakouts(breakouts);
  const out: Array<{ platform: string; label: string }> = [];
  for (const platform of platforms) {
    const seen = new Set<string>();
    for (const item of structured
      .filter((b) => b.platform === platform)
      .slice(0, 4)) {
      const title = cleanInline(item.pattern.patternTitle, 72);
      const hook = cleanInline(item.pattern.hookTemplate, 72);
      const label = cleanInline(hook ? `${title} (hook: ${hook})` : title, 155);
      if (label && !seen.has(label)) {
        seen.add(label);
        out.push({ platform, label });
      }
    }
    for (const cluster of risingFormats
      .filter((r) => r.platform === platform)
      .slice(0, 2)) {
      const label = cleanInline(
        `${cluster.formatArchetype} with ${cluster.hookType} hook`,
        155,
      );
      if (label && !seen.has(label)) {
        seen.add(label);
        out.push({ platform, label });
      }
    }
  }
  return out;
}

export async function buildMonthlyTrendPacket(input: {
  projectId: string;
  now?: Date;
}): Promise<TrendBeatPacketResult> {
  const now = input.now ?? new Date();
  const [breakouts, risingFormats] = await Promise.all([
    listProjectBreakouts(input.projectId, {
      windowDays: MONTHLY_WINDOW_DAYS,
      includeNichePeers: true,
      requirePattern: true,
      limit: MONTHLY_BREAKOUT_LIMIT,
      now,
    }),
    listProjectRisingFormats(input.projectId, {
      includeNichePeers: true,
      limit: MONTHLY_RISING_LIMIT,
      now,
    }),
  ]);
  const structured = structuredNonNoiseBreakouts(breakouts);
  return {
    markdown: formatMonthlyTrendPacket({
      breakouts: structured,
      risingFormats,
    }),
    breakoutCount: structured.length,
    risingFormatCount: risingFormats.length,
  };
}

export async function buildWeeklyTrendPacket(input: {
  projectId: string;
  now?: Date;
}): Promise<TrendBeatPacketResult> {
  const now = input.now ?? new Date();
  const [breakouts, risingFormats] = await Promise.all([
    listProjectBreakouts(input.projectId, {
      windowDays: WEEKLY_WINDOW_DAYS,
      includeNichePeers: true,
      requirePattern: true,
      limit: WEEKLY_BREAKOUT_LIMIT,
      now,
    }),
    listProjectRisingFormats(input.projectId, {
      includeNichePeers: true,
      limit: WEEKLY_RISING_LIMIT,
      now,
    }),
  ]);
  const structured = structuredNonNoiseBreakouts(breakouts);
  return {
    markdown: formatWeeklyTrendPacket({
      breakouts: structured,
      risingFormats,
    }),
    breakoutCount: structured.length,
    risingFormatCount: risingFormats.length,
  };
}
