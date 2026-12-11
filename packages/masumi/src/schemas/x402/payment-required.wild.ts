/**
 * The wild side of the 402 normalizer: what a resource server may send (lenient
 * v1/v2 shapes), how one offered requirement is translated into the node's
 * shape, and the shadow-key filter. `payment-required.schema.ts` owns what Soko
 * may emit. Nothing guesses: a value that cannot be translated is an error.
 */

import { err, ok, type Result } from "neverthrow";
import { z } from "zod";

import {
  CAIP2_EVM_NETWORK_PATTERN,
  EVM_ADDRESS_PATTERN,
} from "../../utils/caip19.js";
import {
  BOUNDED_MAP_MESSAGE,
  boundedMapCheck,
  truncateEcho,
  X402_MAX_ACCEPTS_ENTRIES,
  X402_MAX_AMOUNT_BASE_UNITS,
  X402_MAX_AMOUNT_DIGITS,
  X402_MAX_ERROR_LENGTH,
  X402_MAX_RAW_ADDRESS_LENGTH,
  X402_MAX_RAW_AMOUNT_LENGTH,
  X402_MAX_RAW_NETWORK_LENGTH,
  X402_MAX_RAW_SCHEME_LENGTH,
  X402_MAX_RESOURCE_URL_LENGTH,
  X402_MAX_TIMEOUT_SECONDS,
} from "./payment-required.limits.js";
import { isPrototypePollutingKey } from "./payment-required.sanitize.js";
import {
  wildX402ExtraSchema,
  X402_SUPPORTED_ASSET_TRANSFER_METHOD,
  X402_SUPPORTED_SCHEMES,
  x402ExtensionsSchema,
} from "./payment-required.supported.js";

/**
 * Plain v1 network names → CAIP-2. An unknown name is an error: guessing a
 * chain id would sign on the wrong network. A `Map` because the key is
 * attacker-authored and indexing a literal walks `Object.prototype`
 * (`constructor`, `__proto__`).
 */
const V1_NETWORK_NAME_TO_CAIP2: ReadonlyMap<string, string> = new Map([
  ["base", "eip155:8453"],
  ["base-sepolia", "eip155:84532"],
]);

/**
 * Lenient parse of one wild-dialect requirement entry (v1 or v2 fields).
 * Loose on purpose: unknown keys are forwarded (see
 * `x402PaymentRequirementsSchema`), still under the bounded-map ceiling.
 *
 * `scheme`, `extra.assetTransferMethod` and the timeout cap are shape checks
 * only, so one unsupported option cannot refuse a payable sibling; values are
 * refused per entry in `selectPayableRequirement`, and the emitted schema
 * re-imposes all three. Identity fields are optional because an omitted one is
 * an unpayable entry, not a malformed 402; a wrong type still fails the payload.
 */
const wildRequirementShape = {
  scheme: z.string().min(1).max(X402_MAX_RAW_SCHEME_LENGTH).optional(),
  network: z.string().min(1).max(X402_MAX_RAW_NETWORK_LENGTH).optional(),
  asset: z.string().min(1).max(X402_MAX_RAW_ADDRESS_LENGTH).optional(),
  // Only length is fenced; `normalizeAmount` unifies the spellings and reports why.
  amount: z.string().max(X402_MAX_RAW_AMOUNT_LENGTH).optional(),
  maxAmountRequired: z.string().max(X402_MAX_RAW_AMOUNT_LENGTH).optional(),
  payTo: z.string().min(1).max(X402_MAX_RAW_ADDRESS_LENGTH).optional(),
  maxTimeoutSeconds: z.number().int().positive().optional(),
  extra: wildX402ExtraSchema.optional(),
  /** v1 carries the resource URL per entry, as a plain string. */
  resource: z.string().max(X402_MAX_RESOURCE_URL_LENGTH).optional(),
};

const wildRequirementSchema = z
  .looseObject(wildRequirementShape)
  .refine(boundedMapCheck, { message: BOUNDED_MAP_MESSAGE });

export type WildX402Requirement = z.infer<typeof wildRequirementSchema>;

/** Lenient parse of a wild-dialect 402 body (either generation). */
export const wildPaymentRequiredSchema = z.object({
  x402Version: z.number().int().positive(),
  error: z.string().max(X402_MAX_ERROR_LENGTH).optional(),
  resource: z
    .union([
      z.string().max(X402_MAX_RESOURCE_URL_LENGTH),
      z.object({
        url: z.string().max(X402_MAX_RESOURCE_URL_LENGTH).optional(),
      }),
    ])
    .optional(),
  accepts: z.array(wildRequirementSchema).min(1).max(X402_MAX_ACCEPTS_ENTRIES),
  extensions: x402ExtensionsSchema.optional(),
});

/**
 * Canonicalizes an x402 `network` to a lowercase CAIP-2 id, accepting v1 plain
 * names. Exported because `apps/core` compares the signed header's network
 * against the priced CAIP-2 id; both sides must fold the same dialects.
 */
export function normalizeX402NetworkId(
  network: string,
): Result<string, string> {
  const trimmed = network.trim().toLowerCase();
  if (CAIP2_EVM_NETWORK_PATTERN.test(trimmed)) {
    return ok(trimmed);
  }
  const mapped = V1_NETWORK_NAME_TO_CAIP2.get(trimmed);
  if (mapped !== undefined) {
    return ok(mapped);
  }
  return err(
    `Unknown x402 network "${truncateEcho(network)}"; expected a CAIP-2 id (eip155:*) or one of: ${[...V1_NETWORK_NAME_TO_CAIP2.keys()].join(", ")}`,
  );
}

/** Canonicalizes with `.trim().toLowerCase()` like every Soko-side check and refuses non-ERC-20 addresses, so the pre-charge check and the forwarded payload see one string. */
function normalizeEvmAddress(
  value: string,
  field: "asset" | "payTo",
): Result<string, string> {
  const normalized = value.trim().toLowerCase();
  if (!EVM_ADDRESS_PATTERN.test(normalized)) {
    return err(`Invalid x402 ${field} address: ${truncateEcho(value)}`);
  }
  return ok(normalized);
}

function normalizeAmount(entry: WildX402Requirement): Result<string, string> {
  const { amount, maxAmountRequired } = entry;
  if (
    amount !== undefined &&
    maxAmountRequired !== undefined &&
    amount !== maxAmountRequired
  ) {
    // Disagreeing spellings are a malformed 402; never pick one.
    return err(
      `Conflicting x402 amounts: amount=${truncateEcho(amount)}, maxAmountRequired=${truncateEcho(maxAmountRequired)}`,
    );
  }
  const value = amount ?? maxAmountRequired;
  if (value === undefined) {
    return err(
      "x402 requirement is missing an amount (neither amount nor maxAmountRequired)",
    );
  }
  if (value.length > X402_MAX_AMOUNT_DIGITS) {
    return err(
      `x402 amount is ${value.length} digits, above the ${X402_MAX_AMOUNT_DIGITS}-digit uint256 width`,
    );
  }
  if (!/^\d+$/.test(value)) {
    return err(`Invalid x402 amount: ${truncateEcho(value)}`);
  }
  if (BigInt(value) === 0n) {
    // Refused per entry so a payable sibling can win, not as a charge-time 422.
    return err("x402 amount is 0; a zero demand cannot be charged");
  }
  if (BigInt(value) > X402_MAX_AMOUNT_BASE_UNITS) {
    return err(
      `x402 amount ${value} exceeds the payment node's maximum of ${X402_MAX_AMOUNT_BASE_UNITS}`,
    );
  }
  return ok(value);
}

/**
 * Every key a dialect translation recognizes on an entry, lowercased. Derived
 * from the wild shape so a field added there cannot become forwardable in a
 * shadow spelling (`PayTo` beside `payTo`).
 */
const X402_RECOGNIZED_ENTRY_KEYS_LOWERCASE: ReadonlySet<string> = new Set(
  Object.keys(wildRequirementShape).map((key) => key.toLowerCase()),
);

/**
 * Drops forwarded keys that collide case-insensitively (after trim) with a
 * recognized field, e.g. `PayTo`, `"payTo "`. Such shadow keys would reach the
 * node verbatim, and which spelling it reads is up to a node Soko does not
 * deploy. Other unknown keys pass through.
 *
 * `extra` is not filtered, and the fold does not cover non-whitespace invisibles
 * (U+200B); neither is a diversion risk because the node reads only byte-exact
 * ASCII keys, and stripping a key it reads cannot be undone after the charge.
 */
function dropShadowKeys(
  unknownKeys: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(unknownKeys).filter(
      ([key]) =>
        // Belt and braces: the sanitizer already removed these, but
        // `Object.fromEntries` would re-create an own `__proto__` key.
        !isPrototypePollutingKey(key) &&
        // Trimmed too: `"payTo "` is a distinct JS key. Only collision is decided; other keys keep their whitespace.
        !X402_RECOGNIZED_ENTRY_KEYS_LOWERCASE.has(key.trim().toLowerCase()),
    ),
  );
}

/**
 * Translates one offered requirement into the node's spelling, or says why it
 * cannot be selected. An error concerns this entry only (the caller skips it),
 * and nothing is translated into a supported value. Returns untyped data; the
 * caller's `x402PaymentRequiredSchema.safeParse` decides what may be emitted.
 */
export function selectPayableRequirement(
  entry: WildX402Requirement,
): Result<Record<string, unknown>, string> {
  if (entry.scheme === undefined) {
    return err("x402 requirement is missing scheme");
  }
  if (entry.network === undefined) {
    return err("x402 requirement is missing network");
  }
  if (entry.asset === undefined) {
    return err("x402 requirement is missing asset");
  }
  if (entry.payTo === undefined) {
    return err("x402 requirement is missing payTo");
  }
  if (entry.maxTimeoutSeconds === undefined) {
    return err("x402 requirement is missing maxTimeoutSeconds");
  }
  // Exact spelling: `Exact` is not `exact` (see X402_SUPPORTED_SCHEMES).
  if (!X402_SUPPORTED_SCHEMES.some((supported) => supported === entry.scheme)) {
    return err(
      `Unsupported x402 scheme "${truncateEcho(entry.scheme)}"; expected one of: ${X402_SUPPORTED_SCHEMES.join(", ")}`,
    );
  }
  const assetTransferMethod = entry.extra?.assetTransferMethod;
  if (
    assetTransferMethod !== undefined &&
    assetTransferMethod !== X402_SUPPORTED_ASSET_TRANSFER_METHOD
  ) {
    return err(
      `Unsupported x402 extra.assetTransferMethod "${truncateEcho(assetTransferMethod)}"; expected ${X402_SUPPORTED_ASSET_TRANSFER_METHOD}`,
    );
  }
  if (entry.maxTimeoutSeconds > X402_MAX_TIMEOUT_SECONDS) {
    // Refused, not clamped: clamping would sign against terms never offered.
    return err(
      `x402 maxTimeoutSeconds ${entry.maxTimeoutSeconds} is above the ${X402_MAX_TIMEOUT_SECONDS}-second cap`,
    );
  }
  const network = normalizeX402NetworkId(entry.network);
  if (network.isErr()) {
    return err(network.error);
  }
  const amount = normalizeAmount(entry);
  if (amount.isErr()) {
    return err(amount.error);
  }
  const asset = normalizeEvmAddress(entry.asset, "asset");
  if (asset.isErr()) {
    return err(asset.error);
  }
  const payTo = normalizeEvmAddress(entry.payTo, "payTo");
  if (payTo.isErr()) {
    return err(payTo.error);
  }
  // Unknown keys are forwarded (see x402PaymentRequirementsSchema); only keys
  // a translation consumes are dropped (`maxAmountRequired`, per-entry `resource`).
  const {
    scheme: _scheme,
    network: _network,
    asset: _asset,
    amount: _amount,
    maxAmountRequired: _maxAmountRequired,
    payTo: _payTo,
    maxTimeoutSeconds: _maxTimeoutSeconds,
    extra: _extra,
    resource: _resource,
    ...unknownKeys
  } = entry;
  // Key order is not load-bearing; shadow keys are filtered (see dropShadowKeys).
  return ok({
    ...dropShadowKeys(unknownKeys),
    scheme: entry.scheme,
    network: network.value,
    asset: asset.value,
    amount: amount.value,
    payTo: payTo.value,
    maxTimeoutSeconds: entry.maxTimeoutSeconds,
    ...(entry.extra !== undefined ? { extra: entry.extra } : {}),
  });
}
