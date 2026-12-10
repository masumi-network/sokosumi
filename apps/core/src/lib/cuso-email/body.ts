import { htmlToText } from "@/soko-bot-runner/local-tools";

/** Longer mail is cut: Cuso reads a message, not an attached document. */
export const CUSO_EMAIL_BODY_MAX_CHARS = 8_000;

/** Lines that start the quoted history a mail client appends to a reply. */
const HISTORY_START = [
  /^On\b.*\bwrote:$/i,
  /^Am\b.*\bschrieb\b.*:$/i,
  /^Le\b.*\ba écrit\s?:$/i,
  /^El\b.*\bescribió:$/i,
  /^-{2,}\s*(Original Message|Ursprüngliche Nachricht|Message d'origine)\s*-{2,}$/i,
  /^_{10,}$/,
];
// Outlook's header block: "From: …" followed by "Sent: …" or "Date: …".
const HEADER_FROM = /^(From|Von|De): .+$/i;
const HEADER_SENT = /^(Sent|Date|Gesendet|Datum|Envoyé): .+$/i;
const ATTRIBUTION_TAIL = /\b(wrote|schrieb|a écrit|escribió)\b.*:$/i;
const ATTRIBUTION_HEAD = /^(On|Am|Le|El)\b/i;
const SIGNATURE_DELIMITER = /^--\s?$/;

function historyStart(lines: string[]): number {
  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (HISTORY_START.some((pattern) => pattern.test(trimmed))) return index;
    // Clients wrap a long attribution line: "On …" then "<address> wrote:".
    const next = lines[index + 1]?.trim() ?? "";
    if (ATTRIBUTION_HEAD.test(trimmed) && ATTRIBUTION_TAIL.test(next))
      return index;
    if (HEADER_FROM.test(trimmed) && HEADER_SENT.test(next)) return index;
    if (SIGNATURE_DELIMITER.test(line)) return index;
  }
  return lines.length;
}

const BLOCKQUOTE = /<blockquote[\s\S]*?<\/blockquote>/gi;

/**
 * What the sender wrote in this email: the plain text without the quoted
 * history, quoted lines or signature, capped at `CUSO_EMAIL_BODY_MAX_CHARS`.
 * Mail with only an HTML part is read from its HTML, quotes removed.
 */
export function newEmailText(text: string, html = ""): string {
  const plain = text.trim() ? text : htmlToText(html.replace(BLOCKQUOTE, " "));
  const lines = plain.replace(/\r\n?/g, "\n").split("\n");
  return lines
    .slice(0, historyStart(lines))
    .filter((line) => !line.startsWith(">"))
    .join("\n")
    .trim()
    .slice(0, CUSO_EMAIL_BODY_MAX_CHARS);
}
