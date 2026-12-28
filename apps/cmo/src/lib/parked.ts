import type { CmoOverview } from "@sokosumi/core-client";
import { channelLabel, connectedNetworks, isSocialProvider } from "./calendar";

type Entry = NonNullable<CmoOverview["strategy"]>["calendar"][number];

export interface ParkedChannelSummary {
  channel: string;
  count: number;
  entries: Entry[];
}

/** Ids of planned posts parked until their social network is connected. */
export function parkedEntryIds(overview: CmoOverview): ReadonlySet<string> {
  return new Set(overview.production.parkedForChannel ?? []);
}

/** Ids of planned posts on active channels waiting for the rolling 7-day window. */
export function upcomingEntryIds(overview: CmoOverview): ReadonlySet<string> {
  return new Set(overview.production.upcomingForHorizon ?? []);
}

/** Rolling generation window length in days (defaults to 7). */
export function rollingHorizonDays(overview: CmoOverview): number {
  return overview.production.horizonDays ?? 7;
}

/**
 * Date (`YYYY-MM-DD`) when a planned future entry rolls into the 7-day
 * generation window (`entryDate - horizonDays`).
 */
export function generatesOnDate(entryDate: string, horizonDays = 7): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(entryDate);
  if (!match) return entryDate;
  const date = new Date(
    Date.UTC(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]) - horizonDays,
    ),
  );
  return date.toISOString().slice(0, 10);
}

export interface NextRollingBatch {
  /** Calendar date the next queued batch of posts is scheduled to go out. */
  postDate: string;
  /** Date when Cuso will automatically generate and schedule that batch. */
  generatesOn: string;
  /** Number of posts rolling in on `postDate`. */
  count: number;
  /** Total upcoming posts waiting beyond the current 7-day window. */
  totalUpcoming: number;
}

/**
 * Earliest future day waiting outside the rolling 7-day generation window,
 * used on Today's daily autopilot card to show exactly what generates next.
 */
export function nextRollingBatch(
  overview: CmoOverview,
): NextRollingBatch | null {
  const strategy = overview.approvedStrategy ?? overview.strategy;
  const upcomingIds = upcomingEntryIds(overview);
  if (!strategy || upcomingIds.size === 0) return null;
  const upcomingEntries = strategy.calendar.filter(
    (entry) => entry.status !== "skipped" && upcomingIds.has(entry.id),
  );
  if (upcomingEntries.length === 0) return null;
  upcomingEntries.sort((a, b) => a.date.localeCompare(b.date));
  const postDate = upcomingEntries[0]!.date;
  const count = upcomingEntries.filter(
    (entry) => entry.date === postDate,
  ).length;
  const horizonDays = rollingHorizonDays(overview);
  return {
    postDate,
    generatesOn: generatesOnDate(postDate, horizonDays),
    count,
    totalUpcoming: upcomingEntries.length,
  };
}

/**
 * Plain note explaining the remaining planned posts beyond the 7-day rolling
 * window, e.g. "164 more planned for this month, generated automatically 7 days ahead".
 */
export function upcomingHorizonNote(overview: CmoOverview): string | null {
  const count = upcomingEntryIds(overview).size;
  if (count === 0) return null;
  const days = rollingHorizonDays(overview);
  return `${count.toLocaleString("en-US")} more planned for this month, generated automatically ${days} days ahead`;
}

/**
 * Whether a post was added or swapped in by Cuso's daily news/trend watch
 * rather than being part of the static evergreen calendar.
 */
export function isDailyReactiveEntry(entry: Entry): boolean {
  if (entry.angle === "news_share" || entry.angle === "breaking_news") {
    return true;
  }
  if (!entry.why) return false;
  return /\b(today'?s news|breaking|reactive|daily news|trend reaction)\b/i.test(
    entry.why,
  );
}

/** Social networks the owner turned off without deleting the strategy. */
export function dismissedChannelSet(
  overview: CmoOverview,
): ReadonlySet<string> {
  const strategy = overview.approvedStrategy ?? overview.strategy;
  // Older writes could store a non-social channel, which Cuso makes anyway.
  return new Set(
    (strategy?.dismissedChannels ?? [])
      .map((channel) => channel.toLowerCase())
      .filter(isSocialProvider),
  );
}

/** Social networks the owner opted to generate as manual drafts without OAuth. */
export function manualChannelSet(overview: CmoOverview): ReadonlySet<string> {
  const strategy = overview.approvedStrategy ?? overview.strategy;
  return new Set(
    (strategy?.manualChannels ?? []).map((channel) => channel.toLowerCase()),
  );
}

/**
 * Unmade ideas on a channel the owner turned off stay hidden from Calendar and
 * Today; already-written or published posts remain visible.
 */
export function isDismissedIdea(
  entry: Entry,
  dismissed: ReadonlySet<string>,
  connected: readonly string[] | ReadonlySet<string>,
): boolean {
  if (entry.status !== "idea") return false;
  const key = entry.channel.toLowerCase();
  const isConnected =
    "has" in connected ? connected.has(key) : connected.includes(key);
  return dismissed.has(key) && !isConnected;
}

/**
 * Planned posts parked for unconnected networks, grouped by channel in
 * strategy order so Today and Calendar show one concise row per network.
 * Core already excludes past-dated ideas when computing `parkedForChannel`.
 */
export function parkedByChannel(overview: CmoOverview): ParkedChannelSummary[] {
  const strategy = overview.approvedStrategy ?? overview.strategy;
  const parkedIds = parkedEntryIds(overview);
  if (!strategy || parkedIds.size === 0) return [];
  const beyond = new Set(overview.production.beyondPlan);
  const dismissed = dismissedChannelSet(overview);
  const connected = connectedNetworks(overview.channels);

  const byChannel = new Map<string, Entry[]>();
  for (const entry of strategy.calendar) {
    if (entry.status === "skipped" || beyond.has(entry.id)) continue;
    if (!parkedIds.has(entry.id)) continue;
    if (isDismissedIdea(entry, dismissed, connected)) continue;
    const key = entry.channel.toLowerCase();
    const list = byChannel.get(key) ?? [];
    list.push(entry);
    byChannel.set(key, list);
  }

  const order = new Map<string, number>();
  strategy.channels.forEach((item, index) => {
    const key = item.channel.toLowerCase();
    if (!order.has(key)) order.set(key, index);
  });

  return [...byChannel.entries()]
    .map(([channel, entries]) => ({
      channel,
      count: entries.length,
      entries,
    }))
    .sort(
      (a, b) =>
        (order.get(a.channel) ?? 999) - (order.get(b.channel) ?? 999) ||
        b.count - a.count,
    );
}

function joinChannelNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
}

/**
 * Plain note explaining why the active post count is smaller than the full
 * strategy floor while some networks remain unconnected, e.g.
 * "+ 326 more when you connect LinkedIn, TikTok, and YouTube".
 */
export function parkedPostsNote(overview: CmoOverview): string | null {
  const channels = parkedByChannel(overview);
  if (channels.length === 0) return null;
  const total = channels.reduce((sum, item) => sum + item.count, 0);
  if (total === 0) return null;
  const names = joinChannelNames(
    channels.map((item) => channelLabel(item.channel)),
  );
  return `+ ${total.toLocaleString("en-US")} more when you connect ${names}`;
}
