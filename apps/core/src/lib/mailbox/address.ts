import { createHash } from "node:crypto";
import { domainToASCII } from "node:url";

/** RFC 5322 dot-atom of atext: no quoted local part, no leading, trailing or doubled dot. */
const ATEXT = "[a-z0-9!#$%&'*+\\-/=?^_`{|}~]";
const LOCAL_PART = new RegExp(`^${ATEXT}+(?:\\.${ATEXT}+)*$`);
const LOCAL_PART_MAX = 64;
/** Letter, digit or hyphen labels and at least one dot, checked before IDNA, which would drop a `/` and what follows. */
const DOMAIN =
  /^(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?$/u;
/** The IDNA ASCII result: LDH labels of 1 to 63 characters, 253 in all. */
const ASCII_DOMAIN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * The one sender address of a `From` value, lower-cased, with its domain in
 * IDNA ASCII; null when the value is absent, unparseable or names several
 * addresses (spec T4). Never keyed on the display name. Only a quoted display
 * name may hold specials, so group syntax (`group:a@x.test;`), a `mailto:`
 * address, a second address, a local part that is not a dot-atom and a
 * malformed domain are refused rather than repaired.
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
  const local = email?.slice(0, at) ?? "";
  if (
    !email ||
    at < 1 ||
    local.length > LOCAL_PART_MAX ||
    !LOCAL_PART.test(local) ||
    !DOMAIN.test(email.slice(at + 1))
  )
    return null;
  const domain = domainToASCII(email.slice(at + 1));
  if (!ASCII_DOMAIN.test(domain)) return null;
  return { address: `${local}@${domain}`, domain };
}

/**
 * Names the address a `verified` verdict is about without storing it: Core
 * keeps no outside address (ADR 0098). `address` is `parseSingleSender`'s.
 */
export function verifiedSenderHash(emailId: string, address: string): string {
  return createHash("sha256").update(`${emailId}:${address}`).digest("hex");
}
