import type { RisingFormatCluster } from "@/lib/trends/scoring";
import {
  listProjectBreakouts,
  listProjectRisingFormats,
  type ProjectTrendBreakoutDto,
} from "@/services/trend-query.service";

/** Hard character cap for the monthly strategy "What's Working Right Now" packet. */
export const MONTHLY_TREND_PACKET_MAX_CHARS = 4_000;

/** Hard character cap for the weekly review "This Week's Trend Signals" packet. */
export const WEEKLY_TREND_PACKET_MAX_CHARS = 2_500;

const MONTHLY_WINDOW_DAYS = 28;
const MONTHLY_BREAKOUT_LIMIT = 12;
const MONTHLY_RISING_LIMIT = 8;
const WEEKLY_WINDOW_DAYS = 7;
const WEEKLY_BREAKOUT_LIMIT = 5;
const WEEKLY_RISING_LIMIT = 5;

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
  return `- ${cluster.platform} | ${cluster.formatArchetype} + ${cluster.hookType} (${cluster.trendStatus}, ${cluster.uniqueAccounts} accounts, ${cluster.breakoutCountLast14d} breakouts in 14d vs ${cluster.breakoutCountPrev14d} prior, velocity ${formatNumber(cluster.velocity)}x, median score ${formatNumber(cluster.medianBreakoutScore)})`;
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
        `- [${item.platform}] @${cleanInline(item.account.canonicalHandle, 48)} (${multipleText}, score ${formatNumber(item.breakoutScore)}): ${cleanInline(pattern.patternTitle, 110)}`,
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
    "- guidance: Read the trend-adaptation playbook before testing a new structure. Keep weekly changes focused so you can tell what moved the numbers.",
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
        `- [${item.platform}] @${cleanInline(item.account.canonicalHandle, 48)} (${multipleText}): ${cleanInline(pattern.patternTitle, 100)} (${pattern.formatArchetype} / ${pattern.hookType})`,
        `  - hook: ${cleanInline(pattern.hookTemplate, 130)} | cta: ${cleanInline(pattern.ctaMechanism, 90)}`,
      );
    }
  }

  return enforceCharCeiling(lines.join("\n"), WEEKLY_TREND_PACKET_MAX_CHARS);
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
