/**
 * Hostile-input bounds for the 402 payload, and the guards built on them.
 * Every value in a 402 is attacker-authored; each bound is the tightest value
 * that rejects nothing legitimate.
 */

/**
 * Ceiling on `maxTimeoutSeconds`, the only input to the signed authorization's
 * expiry (`validBefore = now + maxTimeoutSeconds`). The header is a bearer
 * instrument until then, so an unbounded value mints one settleable for ages.
 * Live Bazaar listings span 60–3600 s; the node itself allows 86400 s.
 */
export const X402_MAX_TIMEOUT_SECONDS = 3600;

/**
 * Floor on `maxTimeoutSeconds`, enforced pre-charge: a shorter window expires
 * before the node's answer returns, so credits are charged and the payment
 * dies at `x402_payment_sign_attempts_exhausted`. 60 s is 3x the 20 s sign
 * timeout and the observed minimum across live Bazaar listings.
 */
export const X402_MIN_TIMEOUT_SECONDS = 60;

/** `accepts` entries allowed in one 402; mirrors the node's `maxItems: 20`. */
export const X402_MAX_ACCEPTS_ENTRIES = 20;

/** Raw `asset` / `payTo` length before trimming; stops a huge string reaching the regex. */
export const X402_MAX_RAW_ADDRESS_LENGTH = 64;

/** uint256 in decimal is at most 78 digits — a cheap structural bound. */
export const X402_MAX_AMOUNT_DIGITS = 78;

/** Largest amount the node can persist (Postgres `BIGINT`); larger is refused node-side after the charge. */
export const X402_MAX_AMOUNT_BASE_UNITS = 9223372036854775807n;

/** Raw `scheme` length; an unsupported option must cost only its own entry, so the field is a free string that reaches an error message. */
export const X402_MAX_RAW_SCHEME_LENGTH = 64;

/** Raw `network` length; a CAIP-2 id is at most 41 characters. */
export const X402_MAX_RAW_NETWORK_LENGTH = 64;

/** Raw `amount` / `maxAmountRequired` length; wide enough to report a mistaken amount's digit width. */
export const X402_MAX_RAW_AMOUNT_LENGTH = 256;

/** The 402's human-readable error blurb; logged, never parsed. */
export const X402_MAX_ERROR_LENGTH = 1024;
/** Practical URL ceiling, matching the common 2048-char limit. */
export const X402_MAX_RESOURCE_URL_LENGTH = 2048;
/** Entries allowed in a free-form `extensions` / `extra` map. */
export const X402_MAX_MAP_ENTRIES = 32;
/** Key length allowed in a free-form `extensions` / `extra` map. */
export const X402_MAX_MAP_KEY_LENGTH = 128;
/**
 * Serialized-size ceiling on a bounded map and on a whole requirement entry.
 *
 * Applied to the wild entry and to the emitted one; translation can grow an
 * entry (`base` → `eip155:8453`, +7 characters), so an entry of 8186–8192
 * characters parses wild but fails the emitted check. That fails closed and is
 * far beyond any live listing; raise the emitted ceiling if one ever nears it.
 */
export const X402_MAX_SERIALIZED_LENGTH = 8192;
/**
 * Longest base64 `PAYMENT-REQUIRED` header decoded. Pairs with
 * `X402_PAY_MAX_BODY_BYTES`, the `bodyLimit` on the pay route in `apps/core`
 * that bounds the JSON-body dialect; change neither without the other.
 *
 * 256 KiB covers the largest payload the other bounds permit (20 entries x
 * 8192 plus extras, ~229 KiB as base64).
 */
export const X402_MAX_ENCODED_PAYLOAD_LENGTH = 262_144;

/** `extra.name` / `extra.version` — an EIP-712 domain, never long. */
export const X402_MAX_EIP712_DOMAIN_VALUE_LENGTH = 128;

/**
 * Deepest nesting a 402 value may have, for the sanitizer and canonical-JSON
 * walks. They run before the schema's size caps, so they need their own bound
 * or a deeply nested payload throws a `RangeError`.
 */
export const X402_MAX_JSON_DEPTH = 64;

/**
 * Longest attacker-controlled value any error message repeats back (a
 * full-width uint256 amount). Second fence behind the schema caps, so loosening
 * one cannot reopen a multi-megabyte error string.
 */
export const X402_MAX_ECHOED_VALUE_LENGTH = 78;

/**
 * Longest detail (a prettified zod dump, a pooled URL list) a rejection
 * message may carry. The 128 characters of headroom below
 * `X402_MAX_ERROR_LENGTH` cover the longest caller prefix, so every rejection
 * fits what a 402 may spend on its own `error`.
 */
export const X402_MAX_DETAIL_LENGTH = X402_MAX_ERROR_LENGTH - 128;

/** Shortens a composed error detail to `X402_MAX_DETAIL_LENGTH`, naming the true length; `truncateEcho` bounds a single field instead. */
export function truncateDetail(detail: string): string {
  if (detail.length <= X402_MAX_DETAIL_LENGTH) {
    return detail;
  }
  const suffix = `… (${detail.length} chars)`;
  return `${sliceWholeCodePoints(detail, X402_MAX_DETAIL_LENGTH - suffix.length)}${suffix}`;
}

/** Shortens an attacker-controlled value for an error message, naming the true length. */
export function truncateEcho(value: string): string {
  if (value.length <= X402_MAX_ECHOED_VALUE_LENGTH) {
    return value;
  }
  return `${sliceWholeCodePoints(value, X402_MAX_ECHOED_VALUE_LENGTH)}… (${value.length} chars)`;
}

/**
 * `slice` counts UTF-16 code units, so a cut at an odd offset leaves a lone
 * high surrogate that Postgres writes and some log shippers mangle or reject.
 */
function sliceWholeCodePoints(value: string, maxLength: number): string {
  const lastUnit = value.charCodeAt(maxLength - 1);
  const splitsAPair = lastUnit >= 0xd800 && lastUnit <= 0xdbff;
  return value.slice(0, splitsAPair ? maxLength - 1 : maxLength);
}

/** A free-form attacker-controlled map (`extensions`, unknown `extra` keys, a requirement entry), bounded in entries, key length and serialized size. */
export function boundedMapCheck(value: Record<string, unknown>): boolean {
  const keys = Object.keys(value);
  if (
    keys.length > X402_MAX_MAP_ENTRIES ||
    keys.some((key) => key.length > X402_MAX_MAP_KEY_LENGTH)
  ) {
    return false;
  }
  // Sized by JSON.stringify, the form the node receives. It throws on a
  // hand-built BigInt or cycle, and a check must not throw out of `safeParse`,
  // so that fails closed.
  try {
    return (JSON.stringify(value)?.length ?? 0) <= X402_MAX_SERIALIZED_LENGTH;
  } catch {
    return false;
  }
}

export const BOUNDED_MAP_MESSAGE = `Too many entries, too long a key, or too large serialized (max ${X402_MAX_MAP_ENTRIES} entries, ${X402_MAX_MAP_KEY_LENGTH}-char keys, ${X402_MAX_SERIALIZED_LENGTH} serialized characters)`;
