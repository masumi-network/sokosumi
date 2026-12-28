import type { CmoOverview } from "@sokosumi/core-client";
import { CMO_COMMERCIAL_CALENDAR_PREFIX } from "@sokosumi/utils";

export type CmoCommercial = NonNullable<CmoOverview["commercials"]>[number];
export type CmoCommercialLinkedPost = CmoCommercial["linkedPosts"][number];
export type CmoCommercialScheduleChannel =
  | "instagram"
  | "tiktok"
  | "youtube"
  | "x";

export interface ScheduleCommercialInput {
  channels: CmoCommercialScheduleChannel[];
  scheduledAt?: string;
  caption?: string;
}

export type ScheduleCommercialAction = (
  jobId: string,
  input: ScheduleCommercialInput,
) => Promise<string | null>;

export const COMMERCIAL_FILTER_KEY = "commercial";
const DAY_MS = 86_400_000;

export const COMMERCIAL_CHANNEL_OPTIONS: ReadonlyArray<{
  key: CmoCommercialScheduleChannel;
  label: string;
  requiresConfirmation?: boolean;
}> = [
  { key: "instagram", label: "Instagram Reels" },
  { key: "tiktok", label: "TikTok", requiresConfirmation: true },
  { key: "youtube", label: "YouTube Shorts" },
  { key: "x", label: "X" },
];

export function commercialChannelLabel(provider: string): string {
  const key = provider.trim().toLowerCase();
  return (
    COMMERCIAL_CHANNEL_OPTIONS.find((item) => item.key === key)?.label ??
    key.charAt(0).toUpperCase() + key.slice(1)
  );
}

/** Stable focus id used by Calendar and Chat links to open a commercial sheet. */
export function commercialCalendarId(jobId: string): string {
  return `${CMO_COMMERCIAL_CALENDAR_PREFIX}${jobId}`;
}

export function parseCommercialCalendarId(
  id: string | null | undefined,
): string | null {
  if (!id || !id.startsWith(CMO_COMMERCIAL_CALENDAR_PREFIX)) return null;
  const jobId = id.slice(CMO_COMMERCIAL_CALENDAR_PREFIX.length).trim();
  return jobId.length > 0 ? jobId : null;
}

export function commercialMatchesPillar(
  commercial: Pick<CmoCommercial, "pillar">,
  pillar: string | null,
): boolean {
  if (!pillar) return true;
  return (
    commercial.pillar?.trim().toLowerCase() === pillar.trim().toLowerCase()
  );
}

/**
 * Connected video-capable channels available for scheduling a commercial.
 */
export function connectedCommercialChannels(
  overview: Pick<CmoOverview, "channels">,
): ReadonlyArray<{
  key: CmoCommercialScheduleChannel;
  label: string;
  requiresConfirmation?: boolean;
}> {
  const active = new Set(
    overview.channels
      .filter((channel) => channel.status.toUpperCase() === "ACTIVE")
      .map((channel) => channel.provider.toLowerCase()),
  );
  return COMMERCIAL_CHANNEL_OPTIONS.filter((option) => active.has(option.key));
}

const ACTIVE_LINKED_STATUSES = new Set([
  "SCHEDULED",
  "PUBLISHING",
  "PUBLISHED",
  "NEEDS_APPROVAL",
]);

/** Channels that already have an active or pending-confirmation post for this commercial. */
export function scheduledCommercialProviders(
  commercial: Pick<CmoCommercial, "linkedPosts">,
): Set<string> {
  return new Set(
    commercial.linkedPosts
      .filter((post) => ACTIVE_LINKED_STATUSES.has(post.status))
      .map((post) => post.provider.toLowerCase()),
  );
}

export function commercialDownloadFilename(
  commercial: Pick<CmoCommercial, "title" | "scheduledDate">,
): string {
  const slug = commercial.title
    .toLowerCase()
    .replace(/^commercial:\s*/i, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `commercial-${commercial.scheduledDate}${slug ? `-${slug}` : ""}.mp4`;
}

/**
 * What the schedule form starts with: the caption Cuso posts the film with,
 * from its own script. A film without a stored script names its pillar.
 */
export function commercialDefaultCaption(
  businessName: string,
  commercial: Pick<CmoCommercial, "pillar" | "caption">,
): string {
  if (commercial.caption?.trim()) return commercial.caption.trim();
  const text = commercial.pillar
    ? `${businessName}: ${commercial.pillar}.`
    : `See ${businessName} in action.`;
  return text.slice(0, 240);
}

/**
 * Ensures every week containing a visible commercial is represented alongside
 * the strategy's Monday-first weeks, sorted chronologically.
 */
export function weeksWithCommercials(
  weeks: ReadonlyArray<{ start: string; days: string[] }>,
  commercials: ReadonlyArray<Pick<CmoCommercial, "scheduledDate">>,
): { start: string; days: string[] }[] {
  const byStart = new Map<string, { start: string; days: string[] }>();
  for (const week of weeks) {
    byStart.set(week.start, week);
  }
  for (const commercial of commercials) {
    const utc = new Date(`${commercial.scheduledDate}T00:00:00Z`);
    if (Number.isNaN(utc.getTime())) continue;
    utc.setUTCDate(utc.getUTCDate() - ((utc.getUTCDay() + 6) % 7));
    const start = utc.toISOString().slice(0, 10);
    if (byStart.has(start)) continue;
    const baseMs = utc.getTime();
    const days = Array.from({ length: 7 }, (_, index) =>
      new Date(baseMs + index * DAY_MS).toISOString().slice(0, 10),
    );
    byStart.set(start, { start, days });
  }
  return [...byStart.values()].sort((a, b) => a.start.localeCompare(b.start));
}

function zonedParts(date: Date, timeZone: string): Record<string, number> {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const map: Record<string, number> = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== "literal") map[part.type] = Number(part.value);
  }
  return map;
}

/** Defaults to a clean future slot (at least 2 hours ahead, rounded to the hour). */
export function defaultScheduleDateTime(
  timeZone: string,
  now: Date = new Date(),
): { date: string; time: string } {
  const target = new Date(now.getTime() + 2 * 60 * 60 * 1_000);
  target.setUTCMinutes(0, 0, 0);
  target.setUTCHours(target.getUTCHours() + 1);
  try {
    const parts = zonedParts(target, timeZone);
    const pad = (value: number | undefined) =>
      String(value ?? 0).padStart(2, "0");
    return {
      date: `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`,
      time: `${pad(parts.hour)}:${pad(parts.minute)}`,
    };
  } catch {
    return {
      date: target.toISOString().slice(0, 10),
      time: target.toISOString().slice(11, 16),
    };
  }
}

/**
 * Converts a local wall-clock date (`YYYY-MM-DD`) and time (`HH:MM`) in an
 * IANA time zone into an ISO UTC timestamp string.
 */
export function localDateTimeToIso(
  date: string,
  time: string,
  timeZone: string,
): string | null {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(time.trim());
  if (!dateMatch || !timeMatch) return null;
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  const desiredUtcMs = Date.UTC(year, month - 1, day, hour, minute);
  if (!Number.isFinite(desiredUtcMs)) return null;

  try {
    if (typeof Temporal !== "undefined") {
      const zoned = Temporal.ZonedDateTime.from(
        { year, month, day, hour, minute, timeZone },
        { disambiguation: "reject", overflow: "reject" },
      );
      return new Date(zoned.epochMilliseconds).toISOString();
    }

    // Browsers without Temporal: try the offsets on both sides of any
    // clock change. A skipped minute has no matches, a repeated one has two.
    const wallClock = (instant: number) => {
      const p = zonedParts(new Date(instant), timeZone);
      return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    };
    if (
      new Date(desiredUtcMs).toISOString().slice(0, 16) !==
      `${date.trim()}T${time.trim()}`
    )
      return null;
    const matches = new Set<number>();
    for (const sample of [desiredUtcMs - DAY_MS, desiredUtcMs + DAY_MS]) {
      const instant = desiredUtcMs - (wallClock(sample) - sample);
      if (wallClock(instant) === desiredUtcMs) matches.add(instant);
    }
    const [match] = matches;
    return matches.size === 1 ? new Date(match).toISOString() : null;
  } catch {
    return null;
  }
}

export function linkedPostSummary(
  post: CmoCommercialLinkedPost,
  timeZone: string,
): string {
  const provider = post.provider.toLowerCase();
  if (post.status === "PUBLISHED") return "Published";
  if (
    post.needsConfirmation ||
    (provider === "tiktok" && post.status === "NEEDS_APPROVAL")
  ) {
    return "Needs confirmation on TikTok";
  }
  if (post.status === "NEEDS_APPROVAL") return "Waiting for approval";
  if (post.status === "SCHEDULED" || post.status === "PUBLISHING") {
    if (!post.scheduledAt) return "Scheduled";
    try {
      const formatted = new Date(post.scheduledAt).toLocaleString("en-US", {
        timeZone,
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "numeric",
        minute: "2-digit",
      });
      return `Scheduled for ${formatted}`;
    } catch {
      return "Scheduled";
    }
  }
  return "Didn't go out";
}
