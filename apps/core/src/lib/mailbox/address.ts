import { domainToASCII } from "node:url";

/**
 * What a Mailbox is called: the name recipients see, else the inbox's own,
 * else "". A name with a NUL or a lone surrogate, which PostgreSQL refuses,
 * counts as none.
 */
export const inboxDisplayName = (inbox: {
  from_name?: string | null;
  name?: string | null;
}) =>
  [inbox.from_name, inbox.name]
    .map((name) => name?.trim())
    .find((name) => name && !/[\0\p{Cs}]/u.test(name)) ?? "";

/** RFC 5322 dot-atom of atext: no quoted local part, no leading, trailing or doubled dot. */
const ATEXT = "[A-Za-z0-9!#$%&'*+\\-/=?^_`{|}~]";
const LOCAL_PART = new RegExp(`^${ATEXT}+(?:\\.${ATEXT}+)*$`);
const LOCAL_PART_MAX = 64;
/** Letter, digit or hyphen labels and at least one dot, checked before IDNA, which would drop a `/` and what follows. */
const DOMAIN =
  /^(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?$/u;
/** The IDNA ASCII result: LDH labels of 1 to 63 characters, 253 in all. */
const ASCII_DOMAIN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * The one sender address of a `From` value as written, with only its domain
 * lower-cased, in IDNA ASCII; null when the value is absent, unparseable or names several
 * addresses (spec T4). Never keyed on the display name. Only a quoted display
 * name may hold specials, so group syntax (`group:a@x.test;`), a `mailto:`
 * address, a second address, a local part that is not a dot-atom and a
 * malformed domain are refused rather than repaired.
 */
export function parseExactSender(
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
  const email = match?.[1]?.trim();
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

/** {@link parseExactSender} lower-cased whole, to compare or count senders by. */
export function parseSingleSender(
  value: string | null | undefined,
): { address: string; domain: string } | null {
  const sender = parseExactSender(value);
  return sender && { ...sender, address: sender.address.toLowerCase() };
}

/** An address's local part without case, plus tag or separators, so `c.uso+x` reads as `cuso`. */
export function bareLocalPart(address: string): string {
  return address
    .slice(0, address.lastIndexOf("@"))
    .toLowerCase()
    .replace(/\+.*$/, "")
    .replace(/[^a-z0-9]/g, "");
}

/** Whether mail to this address reaches Cuso, who acts on what he receives. */
export function isCusoAddress(
  address: string,
  cusoAddress: string | undefined,
): boolean {
  const domain = (value: string) =>
    value.slice(value.lastIndexOf("@") + 1).toLowerCase();
  return (
    cusoAddress !== undefined &&
    domain(address) === domain(cusoAddress) &&
    bareLocalPart(address) === bareLocalPart(cusoAddress)
  );
}
