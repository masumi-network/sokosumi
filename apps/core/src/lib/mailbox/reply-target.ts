import { loopGuardReason } from "@/lib/cuso-email/guards";
import { isCusoAddress, parseExactSender } from "@/lib/mailbox/address";
import { MAILBOX_MAX_RECIPIENTS } from "@/lib/mailbox/config";

export interface ReplyTarget {
  /** The one address a reply goes to; null when the email gets no reply. */
  recipient: string | null;
  /** The one address of the `From` header, to warn when the reply goes elsewhere. */
  from: string | null;
  /** Everyone else in To and Cc, for "Reply all"; empty without a recipient. */
  replyAll: string[];
  /** Who in To and Cc "Reply all" does not reach: the address, or the text that is not one. */
  leftOff: string[];
}

export const NO_REPLY: ReplyTarget = {
  recipient: null,
  from: null,
  replyAll: [],
  leftOff: [],
};

const HEADER_BLOCK_BYTES = 1_000_000;

/** Every header of the raw email in order, unfolded; null when the block does not end within the cap. */
function rawHeaders(raw: Buffer): { name: string; value: string }[] | null {
  const start = raw.subarray(0, HEADER_BLOCK_BYTES);
  const end = /\r?\n\r?\n/.exec(start.toString("latin1"))?.index;
  if (end === undefined && raw.length > HEADER_BLOCK_BYTES) return null;
  return start
    .subarray(0, end)
    .toString("utf8")
    .replace(/\r?\n(?=[ \t])/g, "")
    .split(/\r?\n/)
    .flatMap((line) => {
      const colon = line.indexOf(":");
      return colon > 0
        ? [
            {
              name: line.slice(0, colon).trim().toLowerCase(),
              value: line.slice(colon + 1),
            },
          ]
        : [];
    });
}

/** The value without its quoting, as Resend may show a display name. */
function unquoted(value: string): string {
  return value
    .replace(/\\(.)|"/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** The one address of a value Resend shows, where a name may have lost its quotes (`Smith, Ann <…>`). */
const parseShownAddress = (shown: string) =>
  parseExactSender(shown) ??
  parseExactSender(/^[^<>"@:;]*(<[^<>]*>)\s*$/.exec(shown)?.[1]);

/**
 * Whether Resend shows exactly this address for the raw header value: it
 * parses to it, or it is the same text with the quotes gone, or its unquoted
 * name (`Smith, Ann <…>`) has no `@` that could be a second address.
 */
function showsAddress(shown: string, rawValue: string, address: string) {
  const parsed = parseShownAddress(shown);
  return parsed
    ? parsed.address === address
    : unquoted(shown) === unquoted(rawValue);
}

/** What opens a part of an address list whose commas end no entry, and what closes it. */
const CLOSERS = new Map([
  ['"', '"'],
  ["(", ")"],
  ["<", ">"],
  // A group: `Team: a@x.test, b@x.test;`.
  [":", ";"],
]);
/** What still opens inside such a part; inside a group, everything does. */
const NESTED: Record<string, string> = { '"': "", ")": "(", ">": '"' };

/** The entries of a raw address list. One that is malformed or a group stays whole, so it is never repaired. */
function addressEntries(list: string): string[] {
  const entries = [""];
  const open: string[] = [];
  for (let index = 0; index < list.length; index += 1) {
    let char = list[index] ?? "";
    const closer = open.at(-1);
    const closes = CLOSERS.get(char);
    if (char === "," && !closer) {
      entries.push("");
      continue;
    }
    if (char === "\\" && (closer === '"' || closer === ")")) {
      index += 1;
      char += list[index] ?? "";
    } else if (char === closer) open.pop();
    else if (closes && (NESTED[closer ?? ""] ?? char).includes(char))
      open.push(closes);
    entries[entries.length - 1] += char;
  }
  return entries.map((entry) => entry.trim()).filter(Boolean);
}

/**
 * Everyone else the email's own To and Cc headers name (spec T11). Never
 * Resend's `to`: it lists who the email was delivered to, so it can hold
 * someone in Bcc. Whoever is left off is named, never dropped.
 */
function everyoneElse(
  named: string[],
  recipient: string,
  { ownAddress, cusoAddress }: { ownAddress: string; cusoAddress?: string },
): Pick<ReplyTarget, "replyAll" | "leftOff"> {
  const seen = new Set([recipient.toLowerCase(), ownAddress.toLowerCase()]);
  const replyAll: string[] = [];
  const leftOff: string[] = [];
  for (const value of named) {
    const address = parseExactSender(value)?.address;
    const key = (address ?? value).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (
      address &&
      !isCusoAddress(address, cusoAddress) &&
      replyAll.length < MAILBOX_MAX_RECIPIENTS - 1
    )
      replyAll.push(address);
    else leftOff.push(address ?? value);
  }
  return { replyAll, leftOff };
}

/** A header that decides the loop guard, sent twice, is not one answer. */
const SINGLE_GUARD_HEADERS = ["auto-submitted", "precedence"];

/**
 * Who Resend's reply to this email would reach (spec T11): the one address of
 * its one `Reply-To` header, else of its one `From` header, read from the raw
 * MIME. Resend takes no recipient, it picks one itself, so the address must
 * also be the one Resend shows. The local part keeps its case: only its own
 * server may say that two spellings are one person. Anything ambiguous, mail
 * no person wrote, and anything on the Mailbox's own domain has no recipient.
 */
export function replyTarget(input: {
  raw: Buffer;
  provider: {
    from: string;
    replyTo: string[];
    subject: string;
    /** One value per name, so it can only add a reason to refuse. */
    headers: Readonly<Record<string, string>>;
  };
  ownAddress: string;
  cusoAddress?: string;
}): ReplyTarget {
  const { provider, ownAddress } = input;
  const headers = rawHeaders(input.raw);
  if (!headers) return NO_REPLY;
  const values = (name: string) =>
    headers.filter((header) => header.name === name).map(({ value }) => value);
  const single = (all: string[]) =>
    all.length === 1 ? parseExactSender(all[0]) : null;
  const fromValues = values("from");
  const from = single(fromValues);
  const replyTo = values("reply-to");
  const target = replyTo.length > 0 ? single(replyTo) : from;
  const [rawValue = ""] = replyTo.length > 0 ? replyTo : fromValues;
  // Without a Reply-To header, Resend may show none or repeat the From.
  const shown =
    replyTo.length > 0
      ? provider.replyTo
      : [provider.from, ...provider.replyTo];
  const agreed =
    target !== null &&
    (replyTo.length === 0 || shown.length === 1) &&
    shown.every((value) => showsAddress(value, rawValue, target.address));
  const ownDomain = ownAddress.slice(ownAddress.lastIndexOf("@") + 1);
  const own =
    target?.domain === ownDomain || target?.domain.endsWith(`.${ownDomain}`);
  const guarded =
    SINGLE_GUARD_HEADERS.some((name) => values(name).length > 1) ||
    [
      Object.fromEntries(
        headers.map(({ name, value }) => [name, value.trim()]),
      ),
      provider.headers,
    ].some((flat) =>
      loopGuardReason({
        from: from?.address ?? "",
        subject: provider.subject,
        headers: flat,
        ownAddress,
      }),
    );
  if (!agreed || own || guarded)
    return { ...NO_REPLY, from: from?.address ?? null };
  return {
    recipient: target.address,
    from: from?.address ?? null,
    ...everyoneElse(
      [...values("to"), ...values("cc")].flatMap(addressEntries),
      target.address,
      input,
    ),
  };
}
