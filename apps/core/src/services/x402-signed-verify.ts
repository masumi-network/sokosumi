import { CAIP2_EVM_NETWORK_PATTERN } from "@sokosumi/masumi";
import type { X402SignedPayment } from "@sokosumi/masumi/clients";
import {
  X402_MAX_TIMEOUT_SECONDS,
  X402_SUPPORTED_SCHEMES,
} from "@sokosumi/masumi/schemas";
import type { Address, Hex } from "viem";
import {
  parseSignedX402Authorization,
  parseX402BaseUnits,
  prepareX402ReplayHeader,
  type SignedX402Authorization,
  type X402PaymentHeaderDescriptor,
} from "@/helpers/x402-settlement";
import {
  X402_CLOCK_SKEW_TOLERANCE_MS,
  X402_MIN_REMAINING_VALIDITY_MS,
} from "@/services/task-x402-payment.replay";

/**
 * The one check of a signed x402 result from the payment node: is the header
 * it handed back the transfer that was priced, can it settle, and did the
 * managed wallet sign it. Shared by the coworker pay flow's finalize and the
 * x402 Job hire, which runs it BEFORE its debit.
 *
 * Pure: it pages nobody and writes nothing. A failure returns the Sentry
 * message, error type and extra context, and each caller decides what the
 * failure means for its own record. Nothing it returns holds the header.
 */

/** The charged demand a signed node result is checked back against (L2). */
export interface ChargedX402Demand {
  x402Version: 1 | 2;
  /** Canonical lowercase CAIP-2 network id. */
  caip2Network: string;
  /** Canonical lowercase ERC-20 address. */
  asset: string;
  /** Charged amount in token base units. */
  amount: string;
  /** Recipient as verified/charged. */
  payTo: string;
  scheme: string;
  maxTimeoutSeconds: number;
  domainName: string;
  domainVersion: string;
  assetTransferMethod: string | null;
  /** Exact server requirement restored into a v2 header's accepted echo. */
  sourceRequirement: Readonly<Record<string, unknown>>;
  /** Canonical managed-wallet address selected before the debit. */
  evmWalletAddress: string;
}

/**
 * The latest `validBefore` an honestly signed authorization can carry.
 *
 * `maxTimeoutSeconds` on every forwarded `accepts` entry is schema-capped at
 * `X402_MAX_TIMEOUT_SECONDS`, and the x402 exact-EVM client signs
 * `validBefore = signTime + maxTimeoutSeconds` — so no node Soko forwards to
 * can mint a longer window, plus whatever its clock runs ahead by.
 *
 * Without this fence the expiry check had only a lower bound. A `validBefore`
 * of "99999999999" (Wed Nov 16 5138) or "253402300799" (Sat Jan 01 10000)
 * parses to a perfectly valid Date, describes the charged transfer correctly,
 * and was written VERIFIED — leaving a bearer credential against Soko's
 * managed wallet stored essentially forever, in a band that ESCAPES BOTH purge
 * arms (not `lte: now`, and not null). Only a value beyond ~8.64e12 seconds
 * overflows the Date range and falls back to null.
 *
 * EXPORTED for the purge's sake. This is the upper bound on how far ahead a
 * `validBefore` on a stored row may sit, so `X402_UNDATED_HEADER_TTL_MS` — the
 * purge's absolute cutoff — must stay strictly BEYOND it, or the sweep would
 * null a header still inside its window. The purge derives its cutoff from
 * this constant by direct import, so the inequality holds by construction.
 * The per-charge runtime fence in `firstUnsettleableReason` applies the same
 * formula with the demand's own `maxTimeoutSeconds`; this constant is that
 * fence's supremum, so widening the inline fence past the schema cap or the
 * skew tolerance MUST also widen this constant (and with it the purge TTL).
 */
export const X402_MAX_PLAUSIBLE_VALIDITY_MS =
  X402_MAX_TIMEOUT_SECONDS * 1000 + X402_CLOCK_SKEW_TOLERANCE_MS;

const EIP_3009_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

async function hasValidEip3009Signature(
  authorization: SignedX402Authorization,
  charged: ChargedX402Demand,
): Promise<boolean> {
  // The canonical pattern, not a hand-rolled parse: `charged.caip2Network` is
  // canonical by construction (schema-validated and allowlisted), so the one
  // parser everything else uses is the one that must derive the chainId here
  // — a private, laxer copy would drift silently on the next pattern change.
  const match = CAIP2_EVM_NETWORK_PATTERN.exec(charged.caip2Network);
  const reference = match?.[1];
  if (reference === undefined) {
    return false;
  }

  // Outside the try: a verifier that cannot load is a server fault for the
  // caller's error path (500, Sentry), never an "invalid signature" verdict.
  const { verifyTypedData } = await import("viem");
  try {
    return await verifyTypedData({
      address: charged.evmWalletAddress as Address,
      domain: {
        name: charged.domainName,
        version: charged.domainVersion,
        chainId: BigInt(reference),
        verifyingContract: charged.asset as Address,
      },
      types: EIP_3009_TYPES,
      primaryType: "TransferWithAuthorization",
      message: {
        from: authorization.from as Address,
        to: authorization.to as Address,
        value: authorization.value,
        validAfter: BigInt(
          Math.floor(authorization.validAfter.getTime() / 1000),
        ),
        validBefore: BigInt(
          Math.floor(authorization.validBefore.getTime() / 1000),
        ),
        nonce: authorization.nonce as Hex,
      },
      signature: authorization.signature,
    });
  } catch {
    return false;
  }
}

/**
 * Why a signed header could never settle the charge it was produced for, or
 * null when nothing rules it out.
 *
 * The who/how-much assertion answers "does this authorize the transfer that
 * was paid for". It cannot answer "can this transfer ever happen": a header
 * naming another chain, signed under another scheme's settlement semantics,
 * or outside its own validity window describes the charged transfer perfectly
 * and still moves nothing.
 *
 * Returns a CODE, never a message built from node data: the value reaches a
 * Sentry capture and, through the generic 502, nothing else.
 */
function firstUnsettleableReason(
  authorization: SignedX402Authorization,
  charged: ChargedX402Demand,
  now: Date,
): string | null {
  if (authorization.x402Version !== charged.x402Version)
    return "version_mismatch";
  if (!X402_SUPPORTED_SCHEMES.some((scheme) => scheme === authorization.scheme))
    return "scheme_unsupported";
  // The chain the signature is bound to. The EIP-712 domain is reconstructed
  // from the header's v2 `accepted` terms, so this compares its canonical
  // chain with the charged chain rather than comparing spellings.
  if (authorization.network !== charged.caip2Network) return "network_mismatch";
  if (
    authorization.x402Version === 2 &&
    (authorization.scheme !== charged.scheme ||
      authorization.maxTimeoutSeconds !== charged.maxTimeoutSeconds ||
      authorization.domainName !== charged.domainName ||
      authorization.domainVersion !== charged.domainVersion ||
      (authorization.assetTransferMethod ?? "eip3009") !==
        (charged.assetTransferMethod ?? "eip3009"))
  ) {
    return "signing_domain_mismatch";
  }
  const usableFrom = Math.max(
    now.getTime(),
    authorization.validAfter.getTime(),
  );
  if (
    authorization.validBefore.getTime() - usableFrom <
    X402_MIN_REMAINING_VALIDITY_MS
  )
    return "insufficient_remaining_lifetime";
  // The upper fence. An expiry no honest node can have signed is not a longer
  // grant, it is a header Soko refuses to store — see
  // X402_MAX_PLAUSIBLE_VALIDITY_MS.
  if (
    authorization.validBefore.getTime() >
    now.getTime() +
      charged.maxTimeoutSeconds * 1000 +
      X402_CLOCK_SKEW_TOLERANCE_MS
  )
    return "expiry_implausible";
  if (
    authorization.validAfter.getTime() >
    now.getTime() + X402_CLOCK_SKEW_TOLERANCE_MS
  )
    return "not_yet_valid";
  return null;
}

/** A signed result that passed every check, ready to replay. */
export interface VerifiedSignedX402 {
  ok: true;
  authorization: SignedX402Authorization;
  /** The normalized header to send on the resource replay. A bearer secret. */
  replayHeader: X402PaymentHeaderDescriptor;
}

/** Why a signed result failed, for the caller's page. No header inside. */
export interface RejectedSignedX402 {
  ok: false;
  message: string;
  errorType: string;
  extra: Record<string, unknown>;
}

/**
 * Checks a node's signed result against the charged demand, in order: the
 * header is readable, its tuple is the charged transfer (L2), it can settle
 * (L2b), the managed wallet signed it, and it normalizes for replay. The
 * first failure wins, so a re-targeted header reports the more serious
 * `signed_mismatch` and not an expiry it also has.
 *
 * `errorPrefix` names the flow in each `errorType`
 * (`<prefix>_header_unreadable`, `<prefix>_signed_mismatch`, …).
 */
export async function verifySignedX402(
  signed: X402SignedPayment,
  charged: ChargedX402Demand,
  errorPrefix: string,
  now: Date = new Date(),
): Promise<VerifiedSignedX402 | RejectedSignedX402> {
  const caip2Network = signed.caip2Network.toLowerCase();
  const asset = signed.asset.toLowerCase();

  // Read the authorization out of the HEADER, which is the bearer instrument
  // itself — not out of `signed.paymentPayload`, which is the node's own
  // rendering of it and exactly as trustworthy as the summary scalars beside
  // it. A header Soko cannot read is a header Soko cannot verify.
  const parsed = parseSignedX402Authorization(signed.xPaymentHeader);
  if (parsed.isErr()) {
    return {
      ok: false,
      message: "x402 signed payment header could not be read",
      errorType: `${errorPrefix}_header_unreadable`,
      extra: { reason: parsed.error },
    };
  }
  const authorization = parsed.value;

  // Defense-in-depth (L2): the node returns its own account of what it
  // signed. Two layers, because they catch different lies:
  //
  //  - the SUMMARY scalars (caip2Network/asset/amount/payTo) catch a node
  //    that openly reports something other than the charged demand;
  //  - the signed AUTHORIZATION (to/value/from) catches the one that matters,
  //    a node that reports the charged demand truthfully while the header it
  //    hands back authorizes a transfer elsewhere.
  //
  // Amounts compare as BigInt, never as strings: the node spec types `amount`
  // as ^\d+$, which permits "0250000". An unparseable amount is a mismatch.
  const signedAmount = parseX402BaseUnits(signed.amount);
  const chargedAmount = parseX402BaseUnits(charged.amount);
  if (
    caip2Network !== charged.caip2Network ||
    asset !== charged.asset ||
    (authorization.x402Version === 2 &&
      authorization.asset !== charged.asset) ||
    signedAmount === null ||
    chargedAmount === null ||
    signedAmount !== chargedAmount ||
    (authorization.x402Version === 2 &&
      authorization.amount !== chargedAmount) ||
    signed.payTo.toLowerCase() !== charged.payTo.toLowerCase() ||
    (authorization.x402Version === 2 &&
      authorization.payTo !== charged.payTo.toLowerCase()) ||
    authorization.to !== charged.payTo.toLowerCase() ||
    authorization.value !== chargedAmount ||
    authorization.from !== signed.payer.toLowerCase() ||
    authorization.from !== charged.evmWalletAddress
  ) {
    return {
      ok: false,
      message: "x402 signed tuple did not match the charged demand",
      errorType: `${errorPrefix}_signed_mismatch`,
      extra: {
        charged,
        signed: {
          caip2Network,
          asset,
          amount: signed.amount,
          payTo: signed.payTo,
          payer: signed.payer,
        },
        // What the header actually authorizes — the field that settles.
        authorized: {
          to: authorization.to,
          value: authorization.value.toString(),
          from: authorization.from,
          acceptedAsset: authorization.asset,
          acceptedAmount: authorization.amount?.toString() ?? null,
          acceptedPayTo: authorization.payTo,
        },
      },
    };
  }

  // L2b: the header authorizes the right transfer — but can it ever happen?
  const unsettleable = firstUnsettleableReason(authorization, charged, now);
  if (unsettleable !== null) {
    return {
      ok: false,
      message: "x402 signed header cannot settle the charge",
      errorType: `${errorPrefix}_unsettleable_header`,
      extra: {
        reason: unsettleable,
        attemptId: signed.attemptId,
        chargedNetwork: charged.caip2Network,
        headerNetwork: authorization.network,
        headerScheme: authorization.scheme,
        validAfter: authorization.validAfter.toISOString(),
        validBefore: authorization.validBefore.toISOString(),
      },
    };
  }

  // Shape and tuple checks do not prove the managed wallet signed anything.
  // Recover against the exact EIP-712/EIP-3009 domain and message; a hostile
  // node can invent every sibling scalar.
  if (!(await hasValidEip3009Signature(authorization, charged))) {
    return {
      ok: false,
      message: "x402 signed header failed EIP-712 verification",
      errorType: `${errorPrefix}_signature_invalid`,
      extra: { attemptId: signed.attemptId },
    };
  }

  const replayHeader = prepareX402ReplayHeader(
    signed.xPaymentHeader,
    charged.sourceRequirement,
  );
  if (replayHeader.isErr()) {
    return {
      ok: false,
      message: "x402 signed header could not be normalized for resource replay",
      errorType: `${errorPrefix}_replay_header_invalid`,
      extra: { reason: replayHeader.error },
    };
  }

  return { ok: true, authorization, replayHeader: replayHeader.value };
}
