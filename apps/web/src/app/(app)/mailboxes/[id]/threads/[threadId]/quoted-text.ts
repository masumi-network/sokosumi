/**
 * Mail clients wrap lines anew, so any white space counts as one space, and a
 * curly apostrophe counts as a straight one.
 */
const words = (text: string) =>
  text.replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();

/**
 * Apple Mail's quoted "On <date>, Ann <ann@…> wrote:", also in German and
 * Spanish.
 */
const APPLE_INTRO =
  /^\s*>\s*(On|Am|El)\s.*\d.*\s(wrote|schrieb|escribió).*<[^<>\s]+@[^<>\s]+>:\s*$/;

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
  const own = lines.slice(0, start ?? 0).join("\n");
  if (start === null || !own.trim()) return { text, quoted: null };
  const isEarlier = (from: number) => {
    const quote = words(unmarked(lines.slice(from)).join("\n"));
    return earlierTexts.some((earlier) => words(earlier) === quote);
  };
  let from = start;
  if (!isEarlier(from)) {
    // Apple Mail quotes its introducing line too. That line stays visible.
    const intro = lines.findIndex(
      (line, index) => index >= start && line.replace(/^[\s>]+/, "") !== "",
    );
    // Only inside a quote that runs to the end: never in unmarked text.
    const marked = lines.slice(start).every((line) => /^\s*(>|$)/.test(line));
    if (!marked || !APPLE_INTRO.test(lines[intro] ?? ""))
      return { text, quoted: null };
    from = intro + 1;
    if (!isEarlier(from)) return { text, quoted: null };
  }
  return {
    text: lines.slice(0, from).join("\n").trimEnd(),
    quoted: lines.slice(from).join("\n"),
  };
}
