/** Mail clients wrap lines anew, so any white space counts as one space. */
const words = (text: string) => text.replace(/\s+/g, " ").trim();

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

/** The first line after the headers of an Outlook quote. */
function afterHeaders(lines: string[]): number | null {
  let headers: string[] = [];
  for (const [index, line] of lines.entries()) {
    if (HEADER_LINE.test(line)) headers.push(line);
    else if (
      headers.some((header) => SENDER_LINE.test(header)) &&
      headers.some((header) => SUBJECT_LINE.test(header))
    )
      return index;
    else headers = [];
  }
  return null;
}

/** The first line of the ">" block that ends the text. */
function markedStart(lines: string[]): number | null {
  let start = lines.length;
  while (start > 0 && /^\s*(>|$)/.test(lines[start - 1] ?? "")) start -= 1;
  while (start < lines.length && !lines[start]?.trim()) start += 1;
  return start < lines.length ? start : null;
}

export interface SplitText {
  text: string;
  /** The history at the end, without its ">" marks. */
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
  const start = afterHeaders(lines) ?? markedStart(lines);
  if (start === null) return whole;
  const own = lines.slice(0, start).join("\n").trimEnd();
  const history = lines.slice(start);
  const quote = words(unmarked(history).join("\n"));
  if (!own || !quote) return whole;
  return {
    text: own,
    quoted: history
      .map((line) => line.replace(/^(\s*>)+ ?/, ""))
      .join("\n")
      .trim(),
    matched: earlierTexts.some((earlier) => words(earlier) === quote),
  };
}
