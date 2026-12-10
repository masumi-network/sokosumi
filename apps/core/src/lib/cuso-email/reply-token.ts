import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * The signed plus-address Reply-To of an Email thread (ADR 0093):
 * `cuso+<threadId>.<hmac>@<reply domain>`. The token only routes a reply to
 * its thread; it proves nothing about the sender.
 */
interface ReplyTokenOptions {
  domain: string;
  secret: string;
}

const LOCAL_PART = "cuso";
// 80 bits in lowercase hex keeps the local part at 62 of its 64 characters
// and survives mail systems that change the case of addresses.
const SIGNATURE_HEX_LENGTH = 20;
const TOKEN = /^cuso\+([0-9a-f-]{36})\.([0-9a-f]+)$/;

function sign(threadId: string, secret: string): string {
  return createHmac("sha256", secret)
    .update(`cuso-email-thread:${threadId}`)
    .digest("hex")
    .slice(0, SIGNATURE_HEX_LENGTH);
}

export function replyAddress(
  threadId: string,
  { domain, secret }: ReplyTokenOptions,
): string {
  return `${LOCAL_PART}+${threadId}.${sign(threadId, secret)}@${domain}`;
}

/** The bare address of a header value such as `Name <a@b.c>`, lowercased. */
export function bareAddress(value: string): string {
  const angle = /<([^<>]+)>/.exec(value);
  return (angle?.[1] ?? value).trim().toLowerCase();
}

/** The thread a signed Reply-To address names, or null when it names none. */
export function threadIdFromReplyAddress(
  value: string,
  { domain, secret }: ReplyTokenOptions,
): string | null {
  const address = bareAddress(value);
  const at = address.lastIndexOf("@");
  if (at < 0 || address.slice(at + 1) !== domain.toLowerCase()) return null;
  const match = TOKEN.exec(address.slice(0, at));
  const [, threadId, signature] = match ?? [];
  if (!threadId || signature?.length !== SIGNATURE_HEX_LENGTH) return null;
  const expected = Buffer.from(sign(threadId, secret));
  return timingSafeEqual(expected, Buffer.from(signature)) ? threadId : null;
}
