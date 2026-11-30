/**
 * WhatsApp's "Export chat" text file: Android names it `WhatsApp Chat with
 * <name>.txt` (translated, so only "WhatsApp" is certain) and iOS `_chat.txt`.
 */
export function isWhatsAppExport(name: string) {
  return /\.txt$/i.test(name) && /whatsapp|^_chat\.txt$/i.test(name);
}

/**
 * One message line, Android `28/11/26, 21:41 - Ana: text` or iOS
 * `[28/11/26, 21:41:05] Ana: text`, any of `/ . -` between date parts and an
 * optional AM/PM.
 */
const MESSAGE =
  /^\[?(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4}),? (\d{1,2}):(\d{2})(?::\d{2})? ?([AaPp])?\.?[Mm]?\.?\]? (?:[-–] )?([^:]+?): (.*)$/;
/** A line that starts a message, sender or not: anything else continues the last one. */
const STARTS = /^\[?\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4},? \d{1,2}:\d{2}/;

/**
 * A WhatsApp export as rows of date (`YYYY-MM-DD`), time (`HH:MM`, 24h),
 * sender and message. Lines without a sender (Android's notices) are skipped;
 * lines that start no message belong to the one before. The export writes
 * dates in the phone's order, so the file decides: a first number above 12
 * means day first, a second number above 12 means month first, and if no date
 * says, a 12h clock means month first (US) and a 24h clock day first.
 */
export function whatsappChatRows(text: string): string[][] {
  const lines = text
    .replace(/[\u200e\u200f\u202a-\u202e]/g, "")
    .replace(/[\u00a0\u202f]/g, " ")
    .split(/\r?\n/);
  const found: RegExpMatchArray[] = [];
  let last: RegExpMatchArray | undefined;
  for (const line of lines) {
    const match = line.match(MESSAGE);
    if (match) {
      last = match;
      found.push(match);
    } else if (STARTS.test(line)) last = undefined;
    else if (last) last[8] += `\n${line}`;
  }
  const dayFirst = found.some((m) => Number(m[1]) > 12)
    ? true
    : found.some((m) => Number(m[2]) > 12)
      ? false
      : !found.some((m) => m[6]);
  const pad = (value: number | string) => String(value).padStart(2, "0");
  return found.map((m) => {
    const [day, month] = dayFirst ? [m[1], m[2]] : [m[2], m[1]];
    const year = m[3].length === 2 ? `20${m[3]}` : m[3];
    let hour = Number(m[4]) % (m[6] ? 12 : 24);
    if (m[6]?.toLowerCase() === "p") hour += 12;
    return [
      `${year}-${pad(month)}-${pad(day)}`,
      `${pad(hour)}:${m[5]}`,
      m[7].trim(),
      m[8].trim(),
    ];
  });
}
