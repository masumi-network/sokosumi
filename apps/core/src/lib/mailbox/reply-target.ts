import { loopGuardReason } from "@/lib/cuso-email/guards";
import { parseExactSender } from "@/lib/mailbox/address";

export interface ReplyTarget {
  /** The one address a reply goes to; null when the email gets no reply. */
  recipient: string | null;
  /** The one address of the `From` header, to warn when the reply goes elsewhere. */
  from: string | null;
}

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

/**
 * Whether Resend shows exactly this address for the raw header value: it
 * parses to it, or it is the same text with the quotes gone, or its unquoted
 * name (`Smith, Ann <…>`) has no `@` that could be a second address.
 */
function showsAddress(shown: string, rawValue: string, address: string) {
  const parsed =
    parseExactSender(shown) ??
    parseExactSender(/^[^<>"@:;]*(<[^<>]*>)\s*$/.exec(shown)?.[1]);
  return parsed
    ? parsed.address === address
    : unquoted(shown) === unquoted(rawValue);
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
}): ReplyTarget {
  const { provider, ownAddress } = input;
  const headers = rawHeaders(input.raw);
  if (!headers) return { recipient: null, from: null };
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
  return {
    recipient: agreed && !own && !guarded ? target.address : null,
    from: from?.address ?? null,
  };
}
