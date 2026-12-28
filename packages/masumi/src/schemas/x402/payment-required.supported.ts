/**
 * The exact x402 options Soko can settle, plus the free-form maps (`extra`,
 * `extensions`). Shared by the wild reader and the node-shape schema; kept
 * here so neither imports the other and closes a cycle.
 */

import { z } from "zod";

import {
  BOUNDED_MAP_MESSAGE,
  boundedMapCheck,
  X402_MAX_EIP712_DOMAIN_VALUE_LENGTH,
} from "./payment-required.limits.js";

/**
 * The only `extra.assetTransferMethod` Soko forwards. The field picks the
 * wallet's signing primitive, and `parseSignedX402Authorization` (apps/core)
 * reads only an EIP-3009 `{ nonce, validBefore }`; any other method would
 * empty the settlement records the expiry reconciler needs.
 */
export const X402_SUPPORTED_ASSET_TRANSFER_METHOD = "eip3009";

/**
 * The only x402 `scheme` Soko forwards; other schemes (`upto`,
 * `batch-settlement`) change settlement semantics that
 * `parseSignedX402Authorization` (apps/core) does not model. An allowlist so the
 * parser, settlement, core's listing gate and the pay-side source matcher share
 * one source. Growing it also needs the settlement bookkeeping and a
 * scheme-aware source matcher.
 */
export const X402_SUPPORTED_SCHEMES = ["exact"] as const;

/** The 402's free-form `extensions` map, bounded like every other one. */
export const x402ExtensionsSchema = z
  .record(z.string(), z.unknown())
  .refine(boundedMapCheck, { message: BOUNDED_MAP_MESSAGE });

/** The EIP-712 domain values every `extra` may carry; both form the signing domain, so both are typed. */
const x402Eip712DomainShape = {
  name: z.string().max(X402_MAX_EIP712_DOMAIN_VALUE_LENGTH).optional(),
  version: z.string().max(X402_MAX_EIP712_DOMAIN_VALUE_LENGTH).optional(),
};

/**
 * `extra` stays loose for scheme-specific keys, but the keys that change how
 * the wallet signs are typed. This is the emitted shape, so the transfer-method
 * pin is a hard `z.literal`, which keeps the wild reader's per-entry decision
 * unskippable.
 */
export const x402ExtraSchema = z
  .looseObject({
    ...x402Eip712DomainShape,
    assetTransferMethod: z
      .literal(X402_SUPPORTED_ASSET_TRANSFER_METHOD)
      .optional(),
  })
  .refine(boundedMapCheck, { message: BOUNDED_MAP_MESSAGE });

/**
 * The same map as read off a wild 402, with `assetTransferMethod` a plain
 * bounded string: an entry naming Permit2 or ERC-7710 must cost only itself,
 * not the whole payload. A non-string is still a payload-wide failure.
 */
export const wildX402ExtraSchema = z
  .looseObject({
    ...x402Eip712DomainShape,
    assetTransferMethod: z
      .string()
      .max(X402_MAX_EIP712_DOMAIN_VALUE_LENGTH)
      .optional(),
  })
  .refine(boundedMapCheck, { message: BOUNDED_MAP_MESSAGE });
