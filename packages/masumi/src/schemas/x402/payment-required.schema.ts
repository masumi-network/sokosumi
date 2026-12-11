import { err, ok, type Result } from "neverthrow";
import { z } from "zod";

import { CAIP2_EVM_NETWORK_PATTERN } from "../../utils/caip19.js";
import { canonicalJsonKey } from "./payment-required.canonical.js";
import {
  BOUNDED_MAP_MESSAGE,
  boundedMapCheck,
  truncateDetail,
  truncateEcho,
  X402_MAX_ACCEPTS_ENTRIES,
  X402_MAX_AMOUNT_BASE_UNITS,
  X402_MAX_AMOUNT_DIGITS,
  X402_MAX_ENCODED_PAYLOAD_LENGTH,
  X402_MAX_ERROR_LENGTH,
  X402_MAX_RESOURCE_URL_LENGTH,
  X402_MAX_TIMEOUT_SECONDS,
} from "./payment-required.limits.js";
import { stripPrototypePollutingKeys } from "./payment-required.sanitize.js";
import {
  X402_SUPPORTED_SCHEMES,
  x402ExtensionsSchema,
  x402ExtraSchema,
} from "./payment-required.supported.js";
import {
  selectPayableRequirement,
  wildPaymentRequiredSchema,
} from "./payment-required.wild.js";

/**
 * 402 "Payment Required" dialect normalization.
 *
 * - v1: JSON body `{ x402Version: 1, error, accepts }` with `maxAmountRequired`
 *   and plain network names (`"base"`).
 * - v2: base64 `PAYMENT-REQUIRED` header with `amount` and CAIP-2 ids.
 *
 * The node accepts v2-shaped entries only, so either dialect is normalized
 * before forwarding. Unparseable input is an error, never a guess. Wild shapes
 * and per-entry translation live in `payment-required.wild.ts`; this file owns
 * what Soko may emit.
 */

/**
 * The `asset` / `payTo` spelling the normalizer emits: a lowercase ERC-20
 * address, matching what every Soko-side check compares, so Soko never
 * validates one string and forwards another.
 */
const CANONICAL_EVM_ADDRESS_PATTERN = /^0x[0-9a-f]{40}$/;

/**
 * Atomic token base units, bounded by digit width and by what the node can
 * persist, so an absurd amount is a pre-charge rejection.
 *
 * Both structural checks abort, because zod 4 keeps running later checks
 * after a failure: the regex abort stops `BigInt(value)` throwing a
 * `SyntaxError` out of `safeParse`; the length abort stops an over-wide string
 * of valid digits getting a full (quadratic) `BigInt` conversion.
 */
const x402AmountSchema = z
  .string()
  .regex(/^\d+$/, { abort: true })
  .max(X402_MAX_AMOUNT_DIGITS, { abort: true })
  .refine((value) => BigInt(value) <= X402_MAX_AMOUNT_BASE_UNITS, {
    message: `Amount exceeds the payment node's maximum of ${X402_MAX_AMOUNT_BASE_UNITS}`,
  });

/**
 * One v2-shaped payment requirement, as `POST /x402/pay` wants it.
 *
 * Loose: unknown keys pass through. Byte-identity is already gone
 * (normalization rewrites `network`, `asset`, `payTo`), and the node's
 * `accepted` echo has no room for extra keys. Forwarding an ignored key costs
 * nothing, while stripping one the node propagates cannot be undone after the
 * charge. Loose is still bounded like `extensions`/`extra`; colliding keys are
 * dropped (see `dropShadowKeys`).
 *
 * This schema is the only gate on what a selected wild entry may become: every
 * strict bound here is enforced on every entry after selection.
 */
export const x402PaymentRequirementsSchema = z
  .looseObject({
    scheme: z.enum(X402_SUPPORTED_SCHEMES),
    network: z.string().regex(CAIP2_EVM_NETWORK_PATTERN),
    asset: z.string().regex(CANONICAL_EVM_ADDRESS_PATTERN),
    /** Atomic token base units. */
    amount: x402AmountSchema,
    payTo: z.string().regex(CANONICAL_EVM_ADDRESS_PATTERN),
    maxTimeoutSeconds: z
      .number()
      .int()
      .positive()
      .max(X402_MAX_TIMEOUT_SECONDS),
    extra: x402ExtraSchema.optional(),
  })
  .refine(boundedMapCheck, { message: BOUNDED_MAP_MESSAGE });

/** The node's v2 `paymentRequired` shape (`POST /x402/pay` request field). */
export const x402PaymentRequiredSchema = z.object({
  x402Version: z.union([z.literal(1), z.literal(2)]),
  error: z.string().max(X402_MAX_ERROR_LENGTH).optional(),
  resource: z
    .object({ url: z.string().max(X402_MAX_RESOURCE_URL_LENGTH).optional() })
    .optional(),
  accepts: z
    .array(x402PaymentRequirementsSchema)
    // `min(1)` backstops the normalizer's own "no payable entry" error.
    .min(1)
    .max(X402_MAX_ACCEPTS_ENTRIES),
  extensions: x402ExtensionsSchema.optional(),
});

export type X402PaymentRequirements = z.infer<
  typeof x402PaymentRequirementsSchema
>;
export type X402PaymentRequired = z.infer<typeof x402PaymentRequiredSchema>;

/**
 * One normalized requirement paired with the source spelling the server
 * advertised. Core charges against `normalized`; a v2 replay must echo
 * `source` in `PaymentPayload.accepted`, since resource servers may compare
 * their original checksummed requirement.
 */
export interface X402NormalizedRequirementSource {
  normalized: X402PaymentRequirements;
  source: Readonly<Record<string, unknown>>;
}

export interface X402NormalizedPaymentRequired {
  paymentRequired: X402PaymentRequired;
  requirementSources: X402NormalizedRequirementSource[];
}

/** Extension key a server advertises for a client-supplied payment identifier (`coinbase/x402` `specs/extensions/payment_identifier.md`). */
export const X402_PAYMENT_IDENTIFIER_EXTENSION_KEY = "payment-identifier";

function decodeBase64PaymentRequired(value: string): Result<unknown, string> {
  // Bound the encoded string before decoding or trimming; both allocate.
  if (value.length > X402_MAX_ENCODED_PAYLOAD_LENGTH) {
    return err(
      `x402 payment-required header is ${value.length} characters, above the ${X402_MAX_ENCODED_PAYLOAD_LENGTH}-character limit`,
    );
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return err("Empty x402 payment-required payload");
  }
  // `Buffer.from` never throws on bad base64; garbage surfaces as bad JSON below.
  const decoded = Buffer.from(trimmed, "base64").toString("utf8");
  try {
    return ok(JSON.parse(decoded) as unknown);
  } catch {
    return err(
      "x402 payment-required header is not base64-encoded JSON (expected the base64 PAYMENT-REQUIRED transport)",
    );
  }
}

/**
 * Pools every resource URL the payload names (top-level and per-entry) and
 * refuses more than one: differing resources are a malformed 402, never
 * picked between. Pooled over every wild entry, selectable or not, before
 * selection; dropping an unselectable entry's url would silence the conflict.
 */
function poolResourceUrl(
  wild: z.infer<typeof wildPaymentRequiredSchema>,
): Result<string | undefined, string> {
  const topLevelResource =
    typeof wild.resource === "object" ? wild.resource.url : wild.resource;
  const resources = Array.from(
    new Set(
      [topLevelResource, ...wild.accepts.map((entry) => entry.resource)]
        // A blank url is missing, not a second resource; trimming avoids false conflicts.
        .map((value) => value?.trim())
        .filter(
          (value): value is string => value !== undefined && value.length > 0,
        ),
    ),
  );
  if (resources.length > 1) {
    // Truncated per URL and as a whole; up to 21 URLs can still exceed the cap.
    return err(
      `Conflicting x402 resource URLs: ${truncateDetail(resources.map(truncateEcho).join(", "))}`,
    );
  }
  return ok(resources[0]);
}

/**
 * Normalizes either wild 402 dialect to the node's v2 `paymentRequired`
 * shape. Accepts a parsed JSON body (v1 or v2) or the base64 string of the
 * v2 `PAYMENT-REQUIRED` header transport. Fails loud on anything else.
 */
export function normalizeX402PaymentRequiredWithSources(
  input: unknown,
): Result<X402NormalizedPaymentRequired, string> {
  let candidate: unknown = input;
  if (typeof candidate === "string") {
    const decoded = decodeBase64PaymentRequired(candidate);
    if (decoded.isErr()) {
      return err(decoded.error);
    }
    candidate = decoded.value;
  }

  // Before anything reads the payload, so no later step can forward or rebuild with one.
  const sanitized = stripPrototypePollutingKeys(candidate);
  if (sanitized.isErr()) {
    return err(sanitized.error);
  }
  candidate = sanitized.value;

  const wild = wildPaymentRequiredSchema.safeParse(candidate);
  if (!wild.success) {
    return err(
      `Unparseable x402 402 payload: ${truncateDetail(z.prettifyError(wild.error))}`,
    );
  }

  // Before selection, over every wild entry: see poolResourceUrl.
  const resourceUrl = poolResourceUrl(wild.data);
  if (resourceUrl.isErr()) {
    return err(resourceUrl.error);
  }

  // `accepts` is a menu: an option Soko cannot settle (e.g. `batch-settlement`
  // beside `exact`) costs only itself. This is selection, not repair: survivors
  // are fully validated by `x402PaymentRequiredSchema` below.
  const accepts: Record<string, unknown>[] = [];
  const requirementSources: Readonly<Record<string, unknown>>[] = [];
  const refusals: string[] = [];
  for (const [index, entry] of wild.data.accepts.entries()) {
    const selected = selectPayableRequirement(entry);
    if (selected.isErr()) {
      refusals.push(`[${index}] ${selected.error}`);
      continue;
    }
    accepts.push(selected.value);
    requirementSources.push({ ...entry });
  }
  if (accepts.length === 0) {
    // Truncated as a whole: up to 20 attacker-controlled reasons.
    return err(
      `No payable x402 requirement in accepts (${refusals.length} refused): ${truncateDetail(refusals.join(" | "))}`,
    );
  }

  const normalized = {
    x402Version: wild.data.x402Version,
    accepts,
    ...(wild.data.error !== undefined ? { error: wild.data.error } : {}),
    ...(resourceUrl.value !== undefined
      ? { resource: { url: resourceUrl.value } }
      : {}),
    ...(wild.data.extensions !== undefined
      ? { extensions: wild.data.extensions }
      : {}),
  };

  const validated = x402PaymentRequiredSchema.safeParse(normalized);
  if (!validated.success) {
    return err(
      `Normalized x402 payload failed validation: ${truncateDetail(z.prettifyError(validated.error))}`,
    );
  }
  return ok({
    paymentRequired: validated.data,
    requirementSources: validated.data.accepts.map((normalized, index) => ({
      normalized,
      source: requirementSources[index] ?? {},
    })),
  });
}

/**
 * Rebuilds the forwarded 402 with a single `accepts` entry, the one Soko
 * verified against the agent's registered payment sources.
 *
 * Fund-diversion defence: the node picks which entry it signs and nothing
 * node-side constrains `payTo`. `verifyX402DemandAgainstAgentSources` and
 * `preferredNetwork`/`preferredAsset` narrow that, but only this is a pre-sign
 * fence against same-pair entries for another `payTo`, and it covers a
 * different asset on the same chain that a node ignoring `preferredAsset`
 * would sign. Do not remove it.
 *
 * `chosen` is verified against the payload, not trusted: identity, or
 * canonical-JSON equality for a round-tripped entry. The forwarded entry is
 * always the payload's own, re-validated against the node shape. Pure.
 */
export function narrowToChosenRequirement(
  paymentRequired: X402PaymentRequired,
  chosen: X402PaymentRequirements,
): Result<X402PaymentRequired, string> {
  const chosenKey = canonicalJsonKey(chosen);
  const member = paymentRequired.accepts.find(
    (entry) =>
      entry === chosen ||
      (chosenKey !== undefined && canonicalJsonKey(entry) === chosenKey),
  );
  if (member === undefined) {
    return err(
      "The chosen x402 requirement is not one of the payload's accepts entries",
    );
  }

  const narrowed = { ...paymentRequired, accepts: [member] };
  const validated = x402PaymentRequiredSchema.safeParse(narrowed);
  if (!validated.success) {
    return err(
      `Narrowed x402 payload failed validation: ${truncateDetail(z.prettifyError(validated.error))}`,
    );
  }
  return ok(validated.data);
}

/**
 * Whether the 402 advertises the payment-identifier extension; the node 400s a
 * `paymentIdentifier` sent against a 402 that does not, so the pay route gates
 * on this.
 */
export function isX402PaymentIdentifierAdvertised(
  paymentRequired: Pick<X402PaymentRequired, "extensions">,
): boolean {
  const extension =
    paymentRequired.extensions?.[X402_PAYMENT_IDENTIFIER_EXTENSION_KEY];
  // `typeof [] === "object"`; the upstream extension is an object, so exclude arrays.
  return (
    typeof extension === "object" &&
    extension !== null &&
    !Array.isArray(extension)
  );
}
