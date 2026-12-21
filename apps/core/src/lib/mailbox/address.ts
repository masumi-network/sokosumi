import { domainToASCII } from "node:url";

import { parseAddresses } from "@/lib/contacts/capture-provider";

const ADDR_SPEC =
  /^[^\s@<>(),;:"\\[\]]+@[^\s@<>(),;:"\\[\]]+\.[^\s@<>(),;:"\\[\]]+$/;

/**
 * The one sender address of a `From` value, lower-cased, with its domain in
 * IDNA ASCII; null when the value is absent, unparseable or names several
 * addresses (spec T4). Never keyed on the display name.
 */
export function parseSingleSender(
  value: string | null | undefined,
): { address: string; domain: string } | null {
  if (!value?.trim()) return null;
  const parsed = parseAddresses(value);
  if (parsed.length !== 1 || !parsed[0]) return null;
  const email = parsed[0].email;
  if (!ADDR_SPEC.test(email)) return null;
  const at = email.lastIndexOf("@");
  const domain = domainToASCII(email.slice(at + 1));
  if (!domain) return null;
  return { address: `${email.slice(0, at)}@${domain}`, domain };
}
