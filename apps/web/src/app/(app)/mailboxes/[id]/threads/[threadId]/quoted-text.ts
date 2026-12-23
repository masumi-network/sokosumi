/** Mail clients wrap lines anew, so any white space counts as one space. */
const words = (text: string) => text.replace(/\s+/g, " ").trim();

/** Takes off the one quote mark a reply adds, when it marks every line. */
const unmarked = (lines: string[]) =>
  lines.every((line) => /^\s*(>|$)/.test(line))
    ? lines.map((line) => line.replace(/^\s*>/, ""))
    : lines;

const HEADER_LINE =
  /^\W{0,2}(from|sent|date|to|cc|subject|von|gesendet|datum|an|betreff|de|enviado( el)?|fecha|para|asunto)\W{0,2}:/i;
/** Outlook quotes without ">" and names the earlier email in such lines. */
const HEADER_LINES = 3;

/** The first line of the history that ends the text, by its form alone. */
function historyStart(lines: string[]): number | null {
  let start = lines.length;
  while (start > 0 && /^\s*(>|$)/.test(lines[start - 1] ?? "")) start -= 1;
  if (lines.slice(start).some((line) => line.trim())) return start;
  let headers = 0;
  for (const [index, line] of lines.entries()) {
    if (HEADER_LINE.test(line)) headers += 1;
    else if (headers >= HEADER_LINES) return index;
    else headers = 0;
  }
  return null;
}

/**
 * Splits off the history a reply repeats at its end. A quote is only a claim
 * by the sender, so it counts as history only when it is one whole earlier
 * email of the thread, word for word. Anything else stays in `text`: an answer
 * between the quoted lines, a changed or shortened quote, or mail the thread
 * does not show.
 */
export function splitQuotedText(
  text: string,
  earlierTexts: readonly string[],
): { text: string; quoted: string | null } {
  const lines = text.split(/\r?\n/);
  const start = historyStart(lines);
  if (start === null) return { text, quoted: null };
  const quoted = lines.slice(start);
  const quote = words(unmarked(quoted).join("\n"));
  const own = lines.slice(0, start).join("\n").trimEnd();
  if (!own || !earlierTexts.some((earlier) => words(earlier) === quote))
    return { text, quoted: null };
  return { text: own, quoted: quoted.join("\n") };
}
