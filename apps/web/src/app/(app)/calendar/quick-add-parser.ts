import type { CalendarType } from "./calendar-types";

export interface QuickAddPerson {
  id: string;
  name: string;
}

export interface QuickAddInput {
  /** `yyyy-MM-dd` in the calendar's zone. */
  today: string;
  people: readonly QuickAddPerson[];
  viewerId: string | null;
}

export interface QuickAddParse {
  kind: Exclude<CalendarType, "sokoBot" | "marketing" | "newsletter">;
  personId: string | null;
  /** `yyyy-MM-dd`. */
  date: string;
  /** Whether the sentence named a day; without one `date` is only a default. */
  dateGiven: boolean;
  /** Last day of a stretch of days away. */
  to: string | null;
  time: { hour: number; minute: number } | null;
  /** A weekday the thing repeats on (0 Monday … 6 Sunday), or daily. */
  repeat: { weekday: number } | "daily" | null;
  title: string;
  allDay: boolean;
}

const WEEKDAYS = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
];
const MONTHS = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];

function addDays(dayKey: string, days: number): string {
  const date = new Date(`${dayKey}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function weekdayIndex(word: string): number {
  const stem = word.toLowerCase().slice(0, 3);
  return WEEKDAYS.findIndex((day) => day.startsWith(stem));
}

/** The next `weekday` on or after `today`. */
function nextWeekday(today: string, weekday: number): string {
  const current = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7;
  return addDays(today, (weekday - current + 7) % 7);
}

const WEEKDAY_WORD =
  /\b(?:on\s+|next\s+)?(mon|tue|wed|thu|fri|sat|sun)(?:[a-z]*day|[a-z]*)?\b/i;
const TIME = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/gi;
// A month's name, whole or shortened, so "decks" is never December.
const MONTH =
  "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const DATE_RANGE = new RegExp(
  `\\b${MONTH}\\.?\\s+(\\d{1,2})(?:\\s*(?:[–-]|to|until)\\s*(?:${MONTH}\\.?\\s+)?(\\d{1,2}))?\\b`,
  "i",
);
const DATE_RANGE_DAY_FIRST = new RegExp(
  `\\b(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*[–-]\\s*(\\d{1,2})(?:st|nd|rd|th)?)?\\s+${MONTH}\\b`,
  "i",
);

/**
 * One sentence into a thing the Calendar can make. Deterministic and small:
 * an event in the person's own calendar unless a few words say otherwise
 * (a task from "every …" or report/audit/survey/research, a post, a
 * follow-up, days away), the person from a first name, the day from a
 * weekday, "today", "tomorrow" or a month and day, the time from "9:00",
 * "9am" or "14:30", the repeat from "every …". What is left is the title.
 */
export function parseQuickAdd(
  text: string,
  { today, people, viewerId }: QuickAddInput,
): QuickAddParse | null {
  const raw = text.trim();
  if (!raw) return null;
  const low = raw.toLowerCase();
  let title = raw;
  let kind: QuickAddParse["kind"] = "meetings";
  if (
    /\bevery\s+\w+/.test(low) ||
    (/\b(report|audit|survey|research|task)\b/.test(low) &&
      !/\b(call|meeting)\b/.test(low))
  )
    kind = "tasks";
  if (/^post\b|\blinkedin\b|\btweet\b|\binstagram\b|\bx:/.test(low))
    kind = "social";
  if (/follow[- ]?up/.test(low)) kind = "contacts";
  if (/\b(off|holiday|vacation|sick|away|leave)\b/.test(low)) kind = "leave";

  let personId: string | null = kind === "meetings" ? viewerId : null;
  for (const person of people) {
    const first = person.name.trim().split(/\s+/)[0]?.toLowerCase();
    if (first && new RegExp(`\\b${first}\\b`).test(low)) {
      personId = person.id;
      break;
    }
  }
  if (!personId && kind === "leave") personId = viewerId;
  if (!personId && kind === "tasks") personId = viewerId;

  let date =
    kind === "leave" || kind === "contacts" ? today : addDays(today, 1);
  let dateGiven = false;
  let to: string | null = null;
  let repeat: QuickAddParse["repeat"] = null;

  const every = low.match(/\bevery\s+(day|weekday|\w+)\b/);
  if (every) {
    const word = every[1] ?? "";
    repeat =
      word === "day" || word === "weekday"
        ? "daily"
        : weekdayIndex(word) >= 0
          ? { weekday: weekdayIndex(word) }
          : null;
    title = title.replace(/\bevery\s+\w+\b/i, "");
  }
  if (repeat && typeof repeat === "object") {
    date = nextWeekday(today, repeat.weekday);
    dateGiven = true;
  }

  if (/\btoday\b/.test(low)) {
    date = today;
    dateGiven = true;
    title = title.replace(/\btoday\b/i, "");
  } else if (/\btomorrow\b/.test(low)) {
    date = addDays(today, 1);
    dateGiven = true;
    title = title.replace(/\btomorrow\b/i, "");
  } else if (!repeat) {
    const weekday = title.match(WEEKDAY_WORD);
    if (weekday?.[1]) {
      const index = weekdayIndex(weekday[1]);
      // "Monday" on a Monday means next Monday when a time is not today's.
      const onOrAfter = nextWeekday(today, index);
      date = onOrAfter === today ? addDays(today, 7) : onOrAfter;
      dateGiven = true;
      title = title.replace(WEEKDAY_WORD, "");
    }
  }

  const range = title.match(DATE_RANGE);
  const dayFirst = range ? null : title.match(DATE_RANGE_DAY_FIRST);
  const year = Number(today.slice(0, 4));
  const monthDay = (month: number, day: number) => {
    const candidate = `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    // A month already past means next year.
    return candidate < addDays(today, -31)
      ? `${year + 1}${candidate.slice(4)}`
      : candidate;
  };
  if (range?.[1] && range[2]) {
    const month = MONTHS.indexOf(range[1].slice(0, 3).toLowerCase());
    date = monthDay(month, Number(range[2]));
    dateGiven = true;
    if (range[4]) {
      const toMonth = range[3]
        ? MONTHS.indexOf(range[3].slice(0, 3).toLowerCase())
        : month;
      to = monthDay(toMonth, Number(range[4]));
    }
    title = title.replace(DATE_RANGE, "");
  } else if (dayFirst?.[1] && dayFirst[3]) {
    const month = MONTHS.indexOf(dayFirst[3].slice(0, 3).toLowerCase());
    date = monthDay(month, Number(dayFirst[1]));
    dateGiven = true;
    if (dayFirst[2]) to = monthDay(month, Number(dayFirst[2]));
    title = title.replace(DATE_RANGE_DAY_FIRST, "");
  }

  let time: QuickAddParse["time"] = null;
  for (const match of title.matchAll(TIME)) {
    const hour = Number(match[1]);
    const minute = Number(match[2] ?? "0");
    const meridiem = match[3]?.toLowerCase();
    if (!match[2] && !meridiem) continue; // a bare number is not a time
    if (hour > 23 || minute > 59) continue;
    time = {
      hour:
        meridiem === "pm" && hour < 12
          ? hour + 12
          : meridiem === "am" && hour === 12
            ? 0
            : hour,
      minute,
    };
    title = title.replace(match[0], "");
    break;
  }

  const allDay = kind === "leave" || kind === "contacts";
  title = title
    .replace(/\b(at|on|from|until|to)\s*$/i, "")
    .replace(/\s{2,}/g, " ")
    .trim()
    .replace(/[.,;:]+$/, "")
    .trim();
  return {
    kind,
    personId,
    date,
    dateGiven,
    to,
    time,
    repeat,
    title: title || raw,
    allDay,
  };
}

/** The five-field cron of a repeat at a time, for a task schedule. */
export function repeatCron(
  repeat: NonNullable<QuickAddParse["repeat"]>,
  time: QuickAddParse["time"],
): string {
  const hour = time?.hour ?? 9;
  const minute = time?.minute ?? 0;
  if (repeat === "daily") return `${minute} ${hour} * * 1-5`;
  // Cron counts Sunday as 0; the parser counts Monday as 0.
  return `${minute} ${hour} * * ${(repeat.weekday + 1) % 7}`;
}
