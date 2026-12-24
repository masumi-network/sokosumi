import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";

import { getEnv } from "@/config/env";
import { unprocessableEntity } from "@/helpers/error";
import { isCusoAddress, parseExactSender } from "@/lib/mailbox/address";
import { domainTakesMail } from "@/lib/mailbox/recipient-domain";

/** `recipients`: which ones, when Core knows. */
export function recipientInvalid(recipients?: string[]) {
  return unprocessableEntity("This is not an address that takes email", {
    kind: CORE_API_ERROR_KINDS.MAILBOX_RECIPIENT_INVALID,
    ...(recipients && { extensions: { recipients } }),
  });
}

/** One plain address: a display name could show another one than it reaches. */
const plainAddress = (value: string) =>
  /[<>"]/.test(value) ? undefined : parseExactSender(value)?.address;

/**
 * The addresses the person entered, each once in the first list that names
 * it. Refuses the email when one cannot be written to: Cuso takes mail for
 * work he then does, so no Mailbox writes to him.
 */
export function requireRecipients(lists: {
  to: string[];
  cc?: string[];
  bcc?: string[];
}): { to: string[]; cc: string[]; bcc: string[] } {
  const cusoAddress = getEnv().CUSO_EMAIL_FROM;
  const invalid: string[] = [];
  const seen = new Set<string>();
  const read = (values: string[] = []) =>
    values.flatMap((value) => {
      const address = plainAddress(value);
      if (!address || isCusoAddress(address, cusoAddress)) {
        invalid.push(value);
        return [];
      }
      const key = address.toLowerCase();
      if (seen.has(key)) return [];
      seen.add(key);
      return [address];
    });
  const recipients = {
    to: read(lists.to),
    cc: read(lists.cc),
    bcc: read(lists.bcc),
  };
  if (invalid.length > 0) throw recipientInvalid(invalid);
  return recipients;
}

/** Refuses addresses whose domain takes no mail. */
export async function requireDomainsTakeMail(
  addresses: string[],
): Promise<void> {
  const takes = await Promise.all(
    addresses.map((address) =>
      domainTakesMail(address.slice(address.lastIndexOf("@") + 1)),
    ),
  );
  const invalid = addresses.filter((_, index) => !takes[index]);
  if (invalid.length > 0) throw recipientInvalid(invalid);
}
