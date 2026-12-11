import type { CmoOverview } from "@sokosumi/core-client";

export type CmoProduction = CmoOverview["production"];
export type CmoStrategy = NonNullable<CmoOverview["strategy"]>;
export type CmoCalendarEntry = CmoStrategy["calendar"][number];

export type CmoLiveStage = "planning" | "writing" | "media" | "scheduling";

export const CMO_LIVE_STAGES: readonly CmoLiveStage[] = [
  "planning",
  "writing",
  "media",
  "scheduling",
] as const;

const CHANNEL_LABELS: Record<string, string> = {
  x: "X",
  linkedin: "LinkedIn",
  instagram: "Instagram",
  facebook: "Facebook",
  tiktok: "TikTok",
  youtube: "YouTube",
  threads: "Threads",
  bluesky: "Bluesky",
  pinterest: "Pinterest",
  google_ads: "Google Ads",
  meta_ads: "Meta Ads",
  seo: "SEO",
  newsletter: "Newsletter",
};

/** Readable network/channel label for badges and pills. */
export function cmoChannelLabel(channel: string): string {
  const key = channel.trim().toLowerCase();
  return CHANNEL_LABELS[key] ?? channel;
}

/**
 * How far month production is, in percent (0..100). Matches `apps/cmo`:
 * each piece counts its words, its picture when needed, and being ready.
 */
export function cmoProductionShare(production: CmoProduction): number {
  if (production.state === "ready") return 100;
  const steps = production.total * 2 + production.needPictures;
  if (steps === 0) return 0;
  const done = production.written + production.pictured + production.ready;
  return Math.min(100, Math.max(0, Math.round((done / steps) * 100)));
}

/** Active stage of month production while planning or running. */
export function cmoLiveStage(production: CmoProduction): CmoLiveStage | null {
  if (production.state === "planning") return "planning";
  if (production.state !== "running" && production.state !== "starting") {
    return null;
  }
  if (production.total === 0) return "planning";
  if (production.written < production.total) return "writing";
  if (
    production.needPictures > 0 &&
    production.pictured < production.needPictures
  ) {
    return "media";
  }
  return "scheduling";
}

/** Whether a calendar entry is a post, ad, article, or newsletter for the mini calendar grid. */
export type CmoCalendarKind = "post" | "ad" | "article" | "newsletter";

export function cmoCalendarEntryKind(entry: CmoCalendarEntry): CmoCalendarKind {
  const channel = entry.channel.toLowerCase();
  if (channel.includes("ads")) return "ad";
  if (channel === "seo" || entry.format.toLowerCase().includes("article")) {
    return "article";
  }
  if (channel === "newsletter") return "newsletter";
  return "post";
}

/** Monday-first calendar days spanning the strategy's calendar dates. */
export function cmoPlanDays(entries: readonly CmoCalendarEntry[]): string[] {
  const dates = entries
    .map((entry) => entry.date)
    .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date))
    .sort();
  const first = dates[0];
  const last = dates.at(-1);
  if (!first || !last) return [];
  const start = new Date(`${first}T00:00:00Z`);
  const end = new Date(`${last}T00:00:00Z`);
  const startDay = (start.getUTCDay() + 6) % 7;
  start.setUTCDate(start.getUTCDate() - startDay);
  const endDay = (end.getUTCDay() + 6) % 7;
  end.setUTCDate(end.getUTCDate() + (6 - endDay));
  const days: string[] = [];
  const cursor = new Date(start);
  while (cursor <= end && days.length < 42) {
    days.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}

/** Strategy date range like "Dec 1 – Dec 31" or null when empty. */
export function cmoPlanDateRange(
  entries: readonly CmoCalendarEntry[],
): { start: Date; end: Date } | null {
  const dates = entries
    .map((entry) => entry.date)
    .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date))
    .sort();
  const first = dates[0];
  const last = dates.at(-1);
  if (!first || !last) return null;
  return {
    start: new Date(`${first}T00:00:00Z`),
    end: new Date(`${last}T00:00:00Z`),
  };
}

/** Whether the newest strategy version is approved. */
export function isCmoStrategyApproved(overview: CmoOverview): boolean {
  return Boolean(overview.strategyVersion?.approvedAt);
}

/** Total ready and total planned posts for the active month. */
export function cmoMonthCounts(overview: CmoOverview): {
  ready: number;
  total: number;
} {
  const { production } = overview;
  const calendar = (overview.approvedStrategy ?? overview.strategy)?.calendar;
  if (!calendar || calendar.length === 0) {
    return { ready: production.ready, total: production.total };
  }
  const beyond = new Set(production.beyondPlan);
  const parked = new Set(production.parkedForChannel ?? []);
  const active = calendar.filter(
    (entry) =>
      entry.status !== "skipped" &&
      !beyond.has(entry.id) &&
      !parked.has(entry.id),
  );
  const total = Math.max(active.length, production.total);
  const ready = Math.min(
    total,
    production.ready + Math.max(0, active.length - production.total),
  );
  return { ready, total };
}
