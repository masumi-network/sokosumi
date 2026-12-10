import prisma from "@/lib/db/prisma";
import { meetingCalendarEvents } from "@/services/soko-bot-meeting-calendar.service";

const DAY_MS = 24 * 60 * 60 * 1_000;
/** How far back earlier meetings count. */
const HISTORY_DAYS = 365;
/** A guest met this recently is someone the owner knows. */
const RECENT_DAYS = 90;
/** A guest met this often in the last year is someone the owner knows. */
const REGULAR_MEETINGS = 3;

/**
 * How well the owner knows a guest, from the owner's earlier calendar
 * meetings with them. `known` needs no outside research, `met` gets a
 * refresher, `new` gets the full profile.
 */
export interface GuestFamiliarity {
  tier: "known" | "met" | "new";
  meetings: number;
  lastMetAt: Date | null;
}

export function familiarityTier(
  meetings: number,
  lastMetAt: Date | null,
  now: Date,
): GuestFamiliarity["tier"] {
  if (meetings === 0 || !lastMetAt) return "new";
  if (
    meetings >= REGULAR_MEETINGS ||
    now.getTime() - lastMetAt.getTime() <= RECENT_DAYS * DAY_MS
  )
    return "known";
  return "met";
}

/**
 * Familiarity per Contact id, from the owner's meeting touchpoints before
 * `now` (today's meetings are not history). A Contact with none is `new`.
 */
export async function guestFamiliarity(input: {
  workspaceId: string;
  ownerUserId: string;
  contactIds: readonly string[];
  now: Date;
}): Promise<Map<string, GuestFamiliarity>> {
  const contactIds = [...new Set(input.contactIds)];
  const result = new Map<string, GuestFamiliarity>(
    contactIds.map((id) => [id, { tier: "new", meetings: 0, lastMetAt: null }]),
  );
  if (contactIds.length === 0) return result;
  // One row per calendar, event and address: the same meeting held in two
  // calendars, or attended from two addresses, counts once by its start.
  const groups = await prisma.contactInteraction.groupBy({
    by: ["contactId", "occurredAt"],
    where: {
      workspaceId: input.workspaceId,
      contactId: { in: contactIds },
      userId: input.ownerUserId,
      channel: "MEETING",
      occurredAt: {
        gte: new Date(input.now.getTime() - HISTORY_DAYS * DAY_MS),
        lt: input.now,
      },
    },
  });
  const met = new Map<string, { meetings: number; lastMetAt: Date }>();
  for (const { contactId, occurredAt } of groups) {
    const seen = met.get(contactId);
    met.set(contactId, {
      meetings: (seen?.meetings ?? 0) + 1,
      lastMetAt:
        seen && seen.lastMetAt > occurredAt ? seen.lastMetAt : occurredAt,
    });
  }
  for (const [contactId, { meetings, lastMetAt }] of met) {
    result.set(contactId, {
      tier: familiarityTier(meetings, lastMetAt, input.now),
      meetings,
      lastMetAt,
    });
  }
  return result;
}

/** A guest on the owner's calendar this recently is someone the owner knows. */
const CALENDAR_LOOKBACK_DAYS = 30;
const CALENDAR_LOOKBACK_EVENTS = 250;
/** A packed month is rarely more than 1,000 events. */
const CALENDAR_LOOKBACK_PAGES = 4;
/** Sitting in the same webinar is not knowing someone. */
const CALENDAR_MAX_ATTENDEES = 10;

/**
 * Addresses (lowercased) the owner met in the last 30 days, read straight
 * from the calendar: a daily or weekly meeting counts even when Contacts
 * never captured it. Only guests who took part count (see
 * `attendedGuests`). Empty when the calendar can't be read.
 */
export async function calendarRegulars(
  botId: string,
  now: Date,
): Promise<Set<string>> {
  const past = await meetingCalendarEvents(
    botId,
    new Date(now.getTime() - CALENDAR_LOOKBACK_DAYS * DAY_MS),
    now,
    CALENDAR_LOOKBACK_EVENTS,
    CALENDAR_LOOKBACK_PAGES,
  ).catch(() => []);
  const regulars = new Set<string>();
  for (const event of past) {
    if (event.allDay || Date.parse(event.startsAt) >= now.getTime()) continue;
    if (event.guests.length > CALENDAR_MAX_ATTENDEES) continue;
    for (const email of event.attendedGuests) regulars.add(email);
  }
  return regulars;
}

/** Contacts summary kept per guest: a full profile for a first meeting. */
const BACKGROUND_CHARS = { new: 1_500, met: 600 } as const;
const PROFILE_LINKS = 4;

export async function contactProfiles(contactIds: readonly string[]) {
  return prisma.contact.findMany({
    where: {
      id: { in: [...contactIds] },
      mergedIntoId: null,
      archivedAt: null,
    },
    select: {
      id: true,
      name: true,
      summary: true,
      location: true,
      channels: {
        where: { type: { in: ["LINKEDIN", "X", "GITHUB", "WEBSITE"] } },
        select: { type: true, value: true },
        orderBy: { createdAt: "asc" },
      },
    },
  });
}

/** Public profile URLs from stored channels (X and GitHub store a handle). */
export function profileLinks(
  channels: readonly { type: string; value: string }[],
): string[] {
  const links = channels.flatMap(({ type, value }) => {
    if (type === "X") return [`https://x.com/${value}`];
    if (type === "GITHUB") return [`https://github.com/${value}`];
    return /^https:\/\//.test(value) ? [value] : [];
  });
  // A bracket, parenthesis or space would break the brief's Markdown.
  const safe = links.filter((link) => !/[\s()[\]<>]/.test(link));
  return [...new Set(safe)].slice(0, PROFILE_LINKS);
}

function shortDate(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

/**
 * "History" and "Background" lines for a meeting's outside guests: how well
 * the owner knows each, and for guests the owner does not know well, the
 * fuller Contacts profile. Guests without a Contact count as first meetings.
 */
export async function guestHistoryLines(input: {
  workspaceId: string;
  ownerUserId: string;
  guests: readonly { email: string; name: string | null }[];
  contactIdByEmail: ReadonlyMap<string, string>;
  /** Addresses the owner met lately, from `calendarRegulars`. */
  regulars: ReadonlySet<string>;
  now: Date;
  timeZone: string;
}): Promise<string[]> {
  if (input.guests.length === 0) return [];
  const contactIds = input.guests.flatMap(({ email }) => {
    const id = input.contactIdByEmail.get(email.toLowerCase());
    return id ? [id] : [];
  });
  const [familiarity, profiles] = await Promise.all([
    guestFamiliarity({ ...input, contactIds }),
    contactProfiles(contactIds),
  ]);
  const profileById = new Map(profiles.map((row) => [row.id, row]));
  const history: string[] = [];
  const background: string[] = [];
  for (const guest of input.guests) {
    const contactId = input.contactIdByEmail.get(guest.email.toLowerCase());
    const profile = contactId ? profileById.get(contactId) : undefined;
    const label = guest.name?.trim() || profile?.name || guest.email;
    if (input.regulars.has(guest.email.toLowerCase())) {
      history.push(
        `  - ${label}: met in the last ${CALENDAR_LOOKBACK_DAYS} days; the owner knows them, skip their background`,
      );
      continue;
    }
    const known = contactId ? familiarity.get(contactId) : undefined;
    if (!known || known.tier === "new" || !known.lastMetAt) {
      history.push(`  - ${label}: first meeting, no earlier meeting on record`);
    } else {
      const times = known.meetings === 1 ? "once" : `${known.meetings} times`;
      const last = shortDate(known.lastMetAt, input.timeZone);
      history.push(
        known.tier === "known"
          ? `  - ${label}: met ${times} in the last year, last ${last}; the owner knows them, skip their background`
          : `  - ${label}: met ${times} in the last year, last ${last}; a short refresher helps`,
      );
    }
    if (known?.tier === "known" || !profile) continue;
    const links = profileLinks(profile.channels);
    const parts = [
      profile.summary
        ?.replace(/\s+/g, " ")
        .trim()
        .slice(0, BACKGROUND_CHARS[known?.tier === "met" ? "met" : "new"]),
      profile.location?.trim() ? `based in ${profile.location.trim()}` : null,
      links.length > 0 ? `profiles: ${links.join(" ")}` : null,
    ].filter(Boolean);
    if (parts.length > 0) background.push(`  - ${label}: ${parts.join("; ")}`);
  }
  return [
    "- History with the owner:",
    ...history,
    ...(background.length > 0 ? ["- Background:", ...background] : []),
  ];
}
