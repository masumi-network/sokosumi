import { domainToASCII } from "node:url";

const ADDR_SPEC =
  /^[^\s@<>(),;:"\\[\]]+@[^\s@<>(),;:"\\[\]]+\.[^\s@<>(),;:"\\[\]]+$/;

/**
 * The one sender address of a `From` value, lower-cased, with its domain in
 * IDNA ASCII; null when the value is absent, unparseable or names several
 * addresses (spec T4). Never keyed on the display name. Only a quoted display
 * name may hold specials, so group syntax (`group:a@x.test;`), a `mailto:`
 * address and an address list are refused rather than repaired.
 */
export function parseSingleSender(
  value: string | null | undefined,
): { address: string; domain: string } | null {
  if (!value?.trim()) return null;
  let unquoted = "";
  let quoted = false;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (quoted) {
      if (char === "\\") index += 1;
      else if (char === '"') quoted = false;
    } else if (char === '"') {
      quoted = true;
      unquoted += " ";
    } else unquoted += char;
  }
  if (quoted) return null;
  const match =
    /^[^<>:;,\\]*<([^<>]*)>\s*$/.exec(unquoted) ??
    /^\s*([^<>\s]+)\s*$/.exec(unquoted);
  const email = match?.[1]?.trim().toLowerCase();
  if (!email || !ADDR_SPEC.test(email)) return null;
  const at = email.lastIndexOf("@");
  const domain = domainToASCII(email.slice(at + 1));
  if (!domain) return null;
  return { address: `${email.slice(0, at)}@${domain}`, domain };
}
