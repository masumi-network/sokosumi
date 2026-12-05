import type { CmoOverview } from "@sokosumi/core-client";
import { connectedNetworks } from "./calendar";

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

/** Social networks the owner turned off without deleting the strategy. */
export function dismissedChannelSet(
  overview: CmoOverview,
): ReadonlySet<string> {
  const strategy = overview.approvedStrategy ?? overview.strategy;
  return new Set(
    (strategy?.dismissedChannels ?? []).map((channel) => channel.toLowerCase()),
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
