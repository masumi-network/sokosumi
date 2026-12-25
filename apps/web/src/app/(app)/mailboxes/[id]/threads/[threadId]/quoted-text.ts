/** Mail clients wrap lines anew, so any white space counts as one space. */
export const words = (text: string) => text.replace(/\s+/g, " ").trim();

/** Takes off the one quote mark a reply adds, when it marks every line. */
const unmarked = (lines: string[]) =>
  lines.every((line) => /^\s*(>|$)/.test(line))
    ? lines.map((line) => line.replace(/^\s*>/, ""))
    : lines;

/** A header of an Outlook quote. A line marked with ">" is never one. */
const HEADER_LINE =
  /^[^\w>]{0,2}(from|sent|date|to|cc|subject|von|gesendet|datum|an|betreff|de|enviado( el)?|fecha|para|asunto)\W{0,2}:/i;
const SENDER_LINE = /^[^\w>]{0,2}(from|von|de)\W{0,2}:/i;
const SUBJECT_LINE = /^[^\w>]{0,2}(subject|betreff|asunto)\W{0,2}:/i;

/** The line a mail client writes above what it forwards. */
const FORWARD_MARKER =
  /^[>\s]*(-{2,}\s*(forwarded message|weitergeleitete nachricht|mensaje reenviado)|(begin forwarded message|anfang der weitergeleiteten nachricht|inicio del mensaje reenviado)\s*:)/im;
/** A forward may carry no marker line, as from Outlook; its subject says it. */
const FORWARD_SUBJECT = /^\s*(fwd?|wg|rv)\s*:/i;

export function isForward(subject: string, text: string): boolean {
  return FORWARD_SUBJECT.test(subject) || FORWARD_MARKER.test(text);
}

/** The line Outlook may put above those headers. */
const SEPARATOR_LINE =
  /^\s*(_{5,}|-{2,}\s*(original message|ursprüngliche nachricht|mensaje original)\s*-{2,})\s*$/i;

/**
 * Whether the text is only what a mail client writes above a quote, like "On
 * <date>, <name> wrote:". It must name a year or a time: "As Ann wrote:" is the
 * writer's own.
 */
export function isQuoteIntro(text: string): boolean {
  const line = words(text);
  return (
    line.length <= 400 &&
    /^(on|am|el) /i.test(line) &&
    /\b\d{4}\b|\d:\d\d/.test(line) &&
    /(\bwrote|\bschrieb\b.*|\bescribió) ?:$/i.test(line)
  );
}

/** The first line of what introduces the ">" block at `start`, else `start`. */
function introStart(lines: string[], start: number): number {
  let end = start;
  while (end > 0 && !lines[end - 1]?.trim()) end -= 1;
  // Mail clients wrap it over a few lines.
  for (let from = end - 1; from >= Math.max(0, end - 4); from -= 1) {
    if (!lines[from]?.trim()) break;
    if (isQuoteIntro(lines.slice(from, end).join(" "))) return from;
  }
  return start;
}

interface History {
  /** The first line of what introduces the quote. */
  intro: number;
  /** The first line of the quote. */
  start: number;
}

/** What follows the headers of an Outlook quote. */
function afterHeaders(lines: string[]): History | null {
  let headers: string[] = [];
  for (const [index, line] of lines.entries()) {
    if (HEADER_LINE.test(line)) headers.push(line);
    else if (
      headers.some((header) => SENDER_LINE.test(header)) &&
      headers.some((header) => SUBJECT_LINE.test(header))
    ) {
      let intro = index - headers.length;
      while (intro > 0 && !lines[intro - 1]?.trim()) intro -= 1;
      return SEPARATOR_LINE.test(lines[intro - 1] ?? "")
        ? { intro: intro - 1, start: index }
        : { intro: index - headers.length, start: index };
    } else headers = [];
  }
  return null;
}

/** The ">" block that ends the text. */
function markedBlock(lines: string[]): History | null {
  let start = lines.length;
  while (start > 0 && /^\s*(>|$)/.test(lines[start - 1] ?? "")) start -= 1;
  while (start < lines.length && !lines[start]?.trim()) start += 1;
  return start < lines.length
    ? { intro: introStart(lines, start), start }
    : null;
}

export interface SplitText {
  text: string;
  /** The history at the end and what introduces it, without ">" marks. */
  quoted: string | null;
  /** The quote is one whole earlier email, word for word. */
  matched: boolean;
}

/**
 * Splits off the history that ends a reply, by its form: ">" lines, or what
 * follows Outlook's header lines. Text after a ">" block or between quoted
 * lines stays in `text`, and so does everything of a forward.
 */
export function splitQuotedText(
  subject: string,
  text: string,
  earlierTexts: readonly string[],
): SplitText {
  const whole = { text, quoted: null, matched: false };
  if (isForward(subject, text)) return whole;
  const lines = text.split(/\r?\n/);
  const history = afterHeaders(lines) ?? markedBlock(lines);
  if (!history) return whole;
  const own = lines.slice(0, history.intro).join("\n").trimEnd();
  const quote = words(unmarked(lines.slice(history.start)).join("\n"));
  if (!own || !quote) return whole;
  return {
    text: own,
    quoted: lines
      .slice(history.intro)
      .map((line) => line.replace(/^(\s*>)+ ?/, ""))
      .join("\n")
      .trim(),
    matched: earlierTexts.some((earlier) => words(earlier) === quote),
  };
}
