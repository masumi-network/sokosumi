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

/** A line and what it became; null when no single day could be read. */
export interface ListRow {
  line: string;
  event: ListEvent | null;
}

export const MAX_LIST_LINES = 50;

const pad = (n: number) => String(n).padStart(2, "0");
// A date written with its year: 2027-01-12 or 12.1.2027. Slashes are left
// out on purpose: 03/04 is March or April depending on who wrote it.
const ISO = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/;
const DOTTED = /\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/;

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

function realDay(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? `${year}-${pad(month)}-${pad(day)}`
    : null;
}

function readLine(line: string, input: QuickAddInput): ListEvent | null {
  let text = line;
  let written: string | null = null;
  const iso = text.match(ISO);
  const dotted = iso ? null : text.match(DOTTED);
  if (iso) {
    written = realDay(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    if (!written) return null;
    text = text.replace(ISO, " ");
  } else if (dotted) {
    written = realDay(Number(dotted[3]), Number(dotted[2]), Number(dotted[1]));
    if (!written) return null;
    text = text.replace(DOTTED, " ");
  } else if (/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/.test(text)) {
    return null;
  }
  // "12. Jan" is how German writes "12 Jan"; "dic" is Spanish for "dec".
  text = text
    .replace(/\b(\d{1,2})\.\s+(?=\p{L})/giu, "$1 ")
    .replace(/\b(\d{1,2})\s+de\s+(?=\p{L})/giu, "$1 ")
    .replace(
      MONTH_NAME,
      (word) => MONTH_NAMES[word.toLowerCase().replace(".", "")] ?? word,
    );
  const parse = parseQuickAdd(text, input);
  if (!parse || parse.repeat) return null;
  if (!written && !parse.dateGiven) return null;
  return {
    date: written ?? parse.date,
    to: written ? null : parse.to,
    time: parse.time,
    title: parse.title.trim() || line,
  };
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
    .map((line) => ({ line, event: readLine(line, input) }));
}
