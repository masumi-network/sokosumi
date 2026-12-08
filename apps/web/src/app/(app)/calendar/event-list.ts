import { parseQuickAdd, type QuickAddInput } from "./quick-add-parser";

/** One pasted line read as an own event; all day when it names no time. */
export interface ListEvent {
  /** `yyyy-MM-dd`. */
  date: string;
  /** Last day of a stretch of days, else null. */
  to: string | null;
  time: { hour: number; minute: number } | null;
  title: string;
}

/** Why a line became no event: no real day, or a stretch of days with a time. */
export type ListProblem = "noDate" | "timedRange";

/** A line and what it became, or why it became nothing. */
export interface ListRow {
  line: string;
  event: ListEvent | null;
  problem?: ListProblem;
}

export const MAX_LIST_LINES = 50;

export type ListOutcome = "added" | "failed";

/** A list and its run. The Calendar keeps it, so closing the panel mid-run loses nothing. */
export interface ListState {
  text: string;
  /** Per line key: what its last write did. */
  outcomes: Record<string, ListOutcome>;
  busy: boolean;
}

export const EMPTY_LIST: ListState = { text: "", outcomes: {}, busy: false };

const pad = (n: number) => String(n).padStart(2, "0");
// A date written with its year: 2027-01-12 or 12.1.2027. Slashes are left
// out on purpose: 03/04 is March or April depending on who wrote it.
const ISO = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/;
const DOTTED = /\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/;
// A year written after a day and month: "Jan 5 2028", "5 Jan 2028".
const YEAR = /\b(20\d{2})\b/;

// Month names the shipped locales write differently from English.
const MONTH_NAMES: Record<string, string> = {
  januar: "jan",
  märz: "mar",
  mär: "mar",
  mai: "may",
  juni: "jun",
  juli: "jul",
  okt: "oct",
  oktober: "oct",
  dez: "dec",
  dezember: "dec",
  ene: "jan",
  enero: "jan",
  febrero: "feb",
  marzo: "mar",
  abr: "apr",
  abril: "apr",
  mayo: "may",
  junio: "jun",
  julio: "jul",
  ago: "aug",
  agosto: "aug",
  septiembre: "sep",
  octubre: "oct",
  noviembre: "nov",
  dic: "dec",
  diciembre: "dec",
};
const MONTH_NAME = new RegExp(
  // Only right after a day, so a title word like "Mai Tai" stays as typed.
  `(?<=\\b\\d{1,2}\\s{1,3})(${Object.keys(MONTH_NAMES).join("|")})\\.?(?![\\p{L}])`,
  "giu",
);

// "12 Jan" turned to "Jan 12" so a time after it ("12 Jan 14:00") is never
// read as the day. A stretch's end ("4-8 Jan") is left to the quick-add.
const DAY_FIRST =
  /(?<![\d–-]\s?)\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i;

function realDay(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? `${year}-${pad(month)}-${pad(day)}`
    : null;
}

/** A `yyyy-MM-dd` that names a day the calendar has (no 30 February). */
const isRealDay = (key: string) =>
  realDay(
    Number(key.slice(0, 4)),
    Number(key.slice(5, 7)),
    Number(key.slice(8, 10)),
  ) === key;

function readLine(line: string, input: QuickAddInput): ListEvent | ListProblem {
  let text = line;
  let written: string | null = null;
  const iso = text.match(ISO);
  const dotted = iso ? null : text.match(DOTTED);
  if (iso) {
    written = realDay(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    if (!written) return "noDate";
    text = text.replace(ISO, " ");
  } else if (dotted) {
    written = realDay(Number(dotted[3]), Number(dotted[2]), Number(dotted[1]));
    if (!written) return "noDate";
    text = text.replace(DOTTED, " ");
  } else if (/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/.test(text)) {
    return "noDate";
  }
  const year = written ? null : (text.match(YEAR)?.[1] ?? null);
  if (year) text = text.replace(YEAR, " ");
  // "12. Jan" is how German writes "12 Jan"; "dic" is Spanish for "dec".
  text = text
    .replace(/\b(\d{1,2})\.\s+(?=\p{L})/giu, "$1 ")
    .replace(/\b(\d{1,2})\s+de\s+(?=\p{L})/giu, "$1 ")
    .replace(
      MONTH_NAME,
      (word) => MONTH_NAMES[word.toLowerCase().replace(".", "")] ?? word,
    )
    .replace(DAY_FIRST, "$2 $1");
  const parse = parseQuickAdd(text, input);
  if (!parse || parse.repeat) return "noDate";
  if (!written && !parse.dateGiven) return "noDate";
  const inYear = (key: string) => (year ? `${year}${key.slice(4)}` : key);
  const date = written ?? inYear(parse.date);
  const to = written || !parse.to ? null : inYear(parse.to);
  if (!isRealDay(date) || (to && (!isRealDay(to) || to < date)))
    return "noDate";
  // One event cannot be both a stretch of days and a time on one of them.
  if (to && parse.time) return "timedRange";
  return { date, to, time: parse.time, title: parse.title.trim() || line };
}

/** Each non-blank line of a pasted list as one event, up to `MAX_LIST_LINES`. */
export function parseEventList(text: string, input: QuickAddInput): ListRow[] {
  return text
    .split(/\r?\n/)
    .map((raw) =>
      raw
        .replace(/\t+/g, " ")
        .replace(/^\s*(?:[-*•–]|\d+\))\s+/, "")
        .trim(),
    )
    .filter(Boolean)
    .slice(0, MAX_LIST_LINES)
    .map((line) => {
      const read = readLine(line, input);
      return typeof read === "string"
        ? { line, event: null, problem: read }
        : { line, event: read };
    });
}
