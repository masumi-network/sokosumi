import type { CmoOverview } from "@sokosumi/core-client";
import { isSocialProvider, pieceMade } from "./calendar";
import { channelKey } from "./channels";

type Entry = NonNullable<CmoOverview["strategy"]>["calendar"][number];

/** The owner chose to post by hand and no social account is connected. */
export function postingByHand(overview: Pick<CmoOverview, "postingMode">) {
  return overview.postingMode === "self";
}

/** The networks posted from a phone app: a computer sends the post there. */
export function postsFromPhone(channel: string): boolean {
  const key = channel.toLowerCase();
  return key === "instagram" || key === "tiktok";
}

/**
 * The network's own compose page with the words filled in, for the networks
 * that take them from a link; null for the others.
 */
export function composeUrl(channel: string, text: string): string | null {
  const words = encodeURIComponent(text.trim());
  switch (channel.toLowerCase()) {
    case "x":
      return `https://x.com/intent/post?text=${words}`;
    case "linkedin":
      return `https://www.linkedin.com/feed/?shareActive=true&text=${words}`;
    default:
      return null;
  }
}

/**
 * Today's social posts of an owner who posts by hand: the ones made and
 * still to post, and the ones he marked posted. Empty while Cuso posts.
 */
export function postsToShareToday(
  overview: CmoOverview,
  entries: readonly Entry[],
  today: string,
): { left: Entry[]; posted: Entry[] } {
  if (!postingByHand(overview)) return { left: [], posted: [] };
  const media = new Set(overview.media.map((item) => item.entryId));
  const day = entries.filter(
    (entry) =>
      entry.date === today &&
      Boolean(entry.socialPostId) &&
      isSocialProvider(entry.channel.toLowerCase()),
  );
  return {
    left: day.filter(
      (entry) =>
        entry.status === "draft" &&
        Boolean(entry.draft?.trim()) &&
        pieceMade(entry, media.has(entry.id)),
    ),
    posted: day.filter(
      (entry) => entry.status === "published" && entry.postedBy === "owner",
    ),
  };
}

/**
 * The plan's social posts in the 7 days from `today`, per network: what
 * Launch says Cuso makes first, whoever posts it.
 */
export function firstWeekPosts(
  entries: readonly Pick<Entry, "channel" | "date">[],
  networks: readonly string[],
  today: string,
): Map<string, number> {
  const end = new Date(`${today}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 7);
  const last = end.toISOString().slice(0, 10);
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const key = channelKey(entry.channel);
    if (
      !key ||
      !networks.includes(key) ||
      entry.date < today ||
      entry.date >= last
    )
      continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** "best at 12:20", or once that time passed on the day, "still fine today". */
export function bestTime(entry: Pick<Entry, "time">, nowTime: string): string {
  if (!entry.time) return "any time today";
  return entry.time < nowTime ? "still fine today" : `best at ${entry.time}`;
}

/** The owner's "HH:MM" in Cuso's time zone. */
export function timeIn(timeZone: string, now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone,
    }).format(now);
  } catch {
    return now.toISOString().slice(11, 16);
  }
}

/** Whether a pasted link points at the post's own network, as Core checks it. */
export function linkOnNetwork(channel: string, url: string): boolean {
  const hosts: Record<string, readonly string[]> = {
    x: ["x.com", "twitter.com"],
    linkedin: ["linkedin.com", "lnkd.in"],
    instagram: ["instagram.com"],
    facebook: ["facebook.com", "fb.com", "fb.watch"],
    youtube: ["youtube.com", "youtu.be"],
    tiktok: ["tiktok.com"],
  };
  const names = hosts[channel.toLowerCase()];
  if (!names) return false;
  try {
    const parsed = new URL(url.trim());
    const host = parsed.hostname.toLowerCase();
    return (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      names.some((name) => host === name || host.endsWith(`.${name}`))
    );
  } catch {
    return false;
  }
}
