import {
  AUTOMATED_LOCAL,
  emailDomain,
  isAutoReplySubject,
  isBulkMail,
} from "@/lib/contacts/capture-filters";

export type LoopGuardReason =
  | "auto_reply"
  | "bulk"
  | "automated_sender"
  | "own_address";

/**
 * Why Cuso must not answer this mail at all, or null. Answering an
 * auto-reply, a list or another machine, or himself, starts a mail loop.
 */
export function loopGuardReason(input: {
  from: string;
  subject: string;
  headers: Readonly<Record<string, string>>;
  /** Cuso's inbox address, lower-case. */
  ownAddress: string;
}): LoopGuardReason | null {
  const from = input.from.trim().toLowerCase();
  const local = from.slice(0, from.lastIndexOf("@")).split("+")[0] ?? "";
  const domain = emailDomain(from);
  if (`${local}@${domain}` === input.ownAddress) return "own_address";
  if (AUTOMATED_LOCAL.test(local)) return "automated_sender";

  const headers = new Map(
    Object.entries(input.headers).map(([name, value]) => [
      name.toLowerCase(),
      value,
    ]),
  );
  const autoSubmitted = headers.get("auto-submitted")?.trim().toLowerCase();
  if (
    (autoSubmitted && autoSubmitted !== "no") ||
    isAutoReplySubject(input.subject)
  )
    return "auto_reply";
  if (isBulkMail(headers)) return "bulk";
  return null;
}
