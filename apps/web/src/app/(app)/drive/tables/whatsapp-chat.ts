/**
 * WhatsApp's "Export chat" text file: Android names it `WhatsApp Chat with
 * <name>.txt` (translated, so only "WhatsApp" is certain) and iOS `_chat.txt`,
 * or `_chat (1).txt` once a copy is already there.
 */
export function isWhatsAppExport(name: string) {
  return (
    /\.txt$/i.test(name) && /whatsapp|^_chat( ?\(?\d+\)?)?\.txt$/i.test(name)
  );
}

/**
 * The stamp that opens every line WhatsApp writes, Android
 * `28/11/26, 21:41 - ` or iOS `[28/11/26, 21:41:05] `: any of `/ . -` between
 * date parts, the year first in some locales, and an optional AM/PM such as
 * Spanish `p. m.`.
 */
const STAMP =
  /^\[?(\d{1,4})[/.-](\d{1,2})[/.-](\d{2,4}),? (\d{1,2}):(\d{2})(?::\d{2})? ?(?:([AaPp])\.? ?[Mm]\.?)?(?:\]| [-–]) /;
const MESSAGE = new RegExp(`${STAMP.source}([^:]+?): (.*)$`);

/**
 * A WhatsApp export as rows of date (`YYYY-MM-DD`), time (`HH:MM`, 24h),
 * sender and message. Notices are skipped: Android's have no sender, iOS's
 * text starts with a U+200E mark. Lines without a stamp belong to the message
 * before.
 */
export function whatsappChatRows(text: string): string[][] {
  const found: RegExpMatchArray[] = [];
  let last: RegExpMatchArray | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw
      .replace(/[\u200e\u200f\u202a-\u202e]/g, "")
      .replace(/[\u00a0\u202f]/g, " ");
    const match = line.match(MESSAGE);
    if (match && !raw.includes(": \u200e")) found.push((last = match));
    else if (match || STAMP.test(line)) last = undefined;
    else if (last) last[8] += `\n${line}`;
  }
  const dayFirst = dayComesFirst(found);
  const pad = (value: number | string) => String(value).padStart(2, "0");
  return found.map((m) => {
    let hour = Number(m[4]) % (m[6] ? 12 : 24);
    if (m[6]?.toLowerCase() === "p") hour += 12;
    return [
      isoDate(m, dayFirst),
      `${pad(hour)}:${m[5]}`,
      m[7].trim(),
      m[8].trim(),
    ];
  });
}

function isoDate(m: RegExpMatchArray, dayFirst: boolean) {
  const pad = (value: string) => value.padStart(2, "0");
  if (m[1].length === 4) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  const [day, month] = dayFirst ? [m[1], m[2]] : [m[2], m[1]];
  const year = m[3].length === 2 ? `20${m[3]}` : m[3];
  return `${year}-${pad(month)}-${pad(day)}`;
}

/**
 * The export writes dates in the phone's order and messages in time order,
 * so the order that never names a month past 12 and steps back least wins.
 * On a tie, a 12h clock means month first (US) and a 24h clock day first.
 */
function dayComesFirst(found: RegExpMatchArray[]) {
  const misses = (dayFirst: boolean) =>
    found.reduce((count, m, i) => {
      const date = isoDate(m, dayFirst);
      if (Number(date.slice(5, 7)) > 12) return Number.POSITIVE_INFINITY;
      return count + (i && date < isoDate(found[i - 1], dayFirst) ? 1 : 0);
    }, 0);
  const day = misses(true);
  const month = misses(false);
  return day === month ? !found.some((m) => m[6]) : day < month;
}
