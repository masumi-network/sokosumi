import { domainToASCII } from "node:url";

const LOCAL_PART = /^[^\s@<>(),;:"\\[\]]+$/;
/** Letter or digit labels joined by hyphens, checked before IDNA, which would drop a `/` and what follows. */
const DOMAIN =
  /^(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?$/u;

/**
 * The one sender address of a `From` value, lower-cased, with its domain in
 * IDNA ASCII; null when the value is absent, unparseable or names several
 * addresses (spec T4). Never keyed on the display name. Only a quoted display
 * name may hold specials, so group syntax (`group:a@x.test;`), a `mailto:`
 * address, a second address and a malformed domain are refused rather than
 * repaired.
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
    /^[^<>:;,\\@]*<([^<>]*)>\s*$/.exec(unquoted) ??
    /^\s*([^<>\s]+)\s*$/.exec(unquoted);
  const email = match?.[1]?.trim().toLowerCase();
  const at = email?.indexOf("@") ?? -1;
  if (
    !email ||
    at < 1 ||
    !LOCAL_PART.test(email.slice(0, at)) ||
    !DOMAIN.test(email.slice(at + 1))
  )
    return null;
  const domain = domainToASCII(email.slice(at + 1));
  if (!domain) return null;
  return { address: `${email.slice(0, at)}@${domain}`, domain };
}
