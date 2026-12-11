import type {
  MeetingCalendarItem,
  WorkspaceCalendarEntry,
} from "@sokosumi/core-client";
import {
  addDays,
  awayOn,
  dayKeyOf,
  hourOf,
  isWeekend,
} from "@/app/calendar/calendar-model";

/** The working day a suggestion must fit in, in hours. */
const DAY_FROM = 8;
const DAY_TO = 18;
const STEP = 0.5;

export interface FreeSlot {
  /** `yyyy-MM-dd`. */
  date: string;
  /** `HH:mm`. */
  start: string;
  end: string;
}

const pad = (n: number) => String(n).padStart(2, "0");
const clock = (hours: number) =>
  `${pad(Math.floor(hours))}:${pad(Math.round((hours % 1) * 60))}`;

/** A timed meeting of one of these people: the only thing that blocks an hour. */
function blocking(
  entry: WorkspaceCalendarEntry,
  personIds: Set<string>,
): entry is MeetingCalendarItem & { endsAt: Date } {
  return (
    entry.kind === "meeting" &&
    entry.eventType === "meeting" &&
    !entry.allDay &&
    entry.endsAt !== null &&
    entry.person !== null &&
    personIds.has(entry.person.id)
  );
}

/**
 * The first weekday slots, every half hour from 08:00 to 18:00 in the
 * calendar's zone, when none of these people has a meeting or is away. Only
 * what was read counts: a calendar Sokosumi cannot see looks free.
 */
export function findFreeSlots({
  entries,
  personIds,
  range,
  today,
  nowHour,
  minutes,
  timeZone,
  count = 3,
}: {
  entries: readonly WorkspaceCalendarEntry[];
  personIds: readonly string[];
  /** The days that were read; `toDay` is not among them. */
  range: { fromDay: string; toDay: string };
  today: string;
  /** Hours since today began in `timeZone`. */
  nowHour: number;
  minutes: number;
  timeZone: string;
  count?: number;
}): FreeSlot[] {
  const ids = new Set(personIds);
  const length = minutes / 60;
  const meetings = entries.filter(
    (entry): entry is MeetingCalendarItem & { endsAt: Date } =>
      blocking(entry, ids),
  );
  const slots: FreeSlot[] = [];
  for (let day = range.fromDay; day < range.toDay; day = addDays(day, 1)) {
    if (day < today || isWeekend(day)) continue;
    if (
      awayOn(entries, day, timeZone).some(
        (away) => away.person && ids.has(away.person.id),
      )
    )
      continue;
    const busy = meetings.flatMap((entry) => {
      const end = entry.endsAt;
      const startDay = dayKeyOf(entry.scheduledAt, timeZone);
      const endDay = dayKeyOf(end, timeZone);
      if (startDay > day || endDay < day) return [];
      return [
        [
          startDay < day ? 0 : hourOf(entry.scheduledAt, timeZone),
          endDay > day ? 24 : hourOf(end, timeZone),
        ] as const,
      ];
    });
    for (let start = DAY_FROM; start + length <= DAY_TO; start += STEP) {
      if (day === today && start < nowHour) continue;
      const end = start + length;
      if (busy.some(([from, to]) => from < end && to > start)) continue;
      slots.push({ date: day, start: clock(start), end: clock(end) });
      if (slots.length === count) return slots;
    }
  }
  return slots;
}

/**
 * Every free stretch of at least `minutes` on the first `days` weekdays that
 * have one: the free slots of each day joined end to end.
 */
export function freeRanges(
  input: Omit<Parameters<typeof findFreeSlots>[0], "count">,
  days = 5,
): FreeSlot[] {
  const ranges: FreeSlot[] = [];
  let dayCount = 0;
  for (const slot of findFreeSlots({ ...input, count: Infinity })) {
    const last = ranges.at(-1);
    if (last?.date === slot.date && slot.start <= last.end) {
      last.end = slot.end;
      continue;
    }
    if (last?.date !== slot.date && dayCount++ === days) break;
    ranges.push({ ...slot });
  }
  return ranges;
}

/** The people with no meeting at all in what was read: their calendar may be hidden. */
export function unseenPeople(
  entries: readonly WorkspaceCalendarEntry[],
  personIds: readonly string[],
): string[] {
  const seen = new Set(
    entries.flatMap((entry) =>
      entry.kind === "meeting" && entry.person ? [entry.person.id] : [],
    ),
  );
  return personIds.filter((id) => !seen.has(id));
}

/**
 * An event's length in minutes. The form's own default caps a late hour at
 * 23:59, which is still an hour; an End typed by hand is taken as it is.
 */
export function eventMinutes(
  start: string,
  end: string,
  endByHand = false,
): number {
  const minutes = (time: string) => {
    const [hours = 0, mins = 0] = time.split(":").map(Number);
    return hours * 60 + mins;
  };
  const length =
    minutes(!endByHand && end === "23:59" ? "24:00" : end) - minutes(start);
  return length > 0 ? length : 60;
}
