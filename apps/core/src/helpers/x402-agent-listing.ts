import * as Sentry from "@sentry/node";
import type {
  AgentPaymentSource,
  AgentPaymentSourceAmount,
  CreditCost,
} from "@sokosumi/database";
import { PricingType } from "@sokosumi/database";
import { EVM_ADDRESS_PATTERN } from "@sokosumi/masumi";
import { X402_SUPPORTED_SCHEMES } from "@sokosumi/masumi/schemas";
import { convertCentsToCredits } from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";
import type { X402ReadySource } from "@/lib/agent-catalog/x402";
import {
  findX402ReadySource,
  isX402NetworkAllowed,
} from "@/lib/agent-catalog/x402";
import type {
  X402DynamicAgentPaymentSource,
  X402FixedAgentPaymentSource,
} from "@/schemas/x402-agent.schema";
import { calculateCentsFromX402Amount } from "./x402-pricing";

export interface X402ListingGateContext {
  /** CreditCost table rows; CAIP-19 keyed rows price the x402 assets. */
  creditCosts: CreditCost[];
  /** Buy-side ready (network, asset) pairs from getX402ReadySources. */
  readySources: readonly X402ReadySource[];
  /** Deployment environment, gates the per-env CAIP-2 network allowlist. */
  network: "Preprod" | "Mainnet";
}

export type X402AgentPaymentSourceRow = Pick<
  AgentPaymentSource,
  "network" | "payTo" | "pricingType" | "scheme"
> & {
  amounts: Pick<AgentPaymentSourceAmount, "unit" | "amount" | "decimals">[];
};

/**
 * Pricing misconfigurations already reported to Sentry by this process.
 *
 * The gates run on every listing GET and pay attempt, so an unthrottled capture
 * would let any authenticated caller turn one operator error into per-request
 * Sentry volume. Keys are error name + message, so two error classes with one
 * message do not suppress each other. A full set is cleared, not left to report
 * every later error on every request.
 */
const REPORTED_PRICING_MISCONFIGURATION_CAP = 100;
const reportedPricingMisconfigurations = new Set<string>();
// One capture per process for all values that defeat key derivation: without a
// flag they would reopen the per-request Sentry volume.
let hasReportedHostileClassifierFailure = false;

/**
 * Best-effort dedupe key. Even the fallback can throw (a Proxy can poison
 * Symbol.toStringTag): the caller's outer catch is the never-throw floor.
 */
function toPricingMisconfigurationKey(error: unknown): string {
  try {
    if (error instanceof Error) {
      return `${error.name}: ${error.message}`;
    }
    return String(error);
  } catch {
    return Object.prototype.toString.call(error);
  }
}

/**
 * Classifies a `calculateCentsFromX402Amount` throw and reports
 * misconfigurations to Sentry (once per process per distinct error).
 *
 * Returns `false` only for the helper's own 422s, which the pay endpoint
 * enforces identically pre-charge. Everything else returns `true`, so an
 * unforeseen error surfaces instead of silently dropping agents as "unpriced".
 */
export function reportX402PricingMisconfiguration(error: unknown): boolean {
  try {
    if (error instanceof HTTPException && error.status < 500) {
      return false;
    }
    const key = toPricingMisconfigurationKey(error);
    if (!reportedPricingMisconfigurations.has(key)) {
      if (
        reportedPricingMisconfigurations.size >=
        REPORTED_PRICING_MISCONFIGURATION_CAP
      ) {
        reportedPricingMisconfigurations.clear();
      }
      reportedPricingMisconfigurations.add(key);
      Sentry.captureException(error);
    }
    return true;
  } catch {
    // Never-throw floor: the `error.status` read and the key derivation can both
    // throw on a hostile value. Such a value is not a known 422, so it counts
    // as misconfiguration.
    if (!hasReportedHostileClassifierFailure) {
      hasReportedHostileClassifierFailure = true;
      try {
        Sentry.captureException(error);
      } catch {
        // A value Sentry itself cannot serialize — nothing left to do safely.
      }
    }
    return true;
  }
}

/**
 * The identity gates every advertised x402 source must pass. Shared by the fixed
 * and dynamic builders, which both feed the pay endpoint's source matching, so
 * listing and pay cannot drift apart per pricing type.
 *
 * Scheme: matched case-insensitively because registry text is capitalized
 * (`"Exact"`) while the wire value is lowercase. Non-x402 rails write null.
 *
 * `payTo`: the pay endpoint only accepts an EVM_ADDRESS_PATTERN-validated 402,
 * so any other recipient could never be matched.
 *
 * `chain` and `paymentSourceType` are deliberately not gated: both are free-form
 * registry text. The CAIP-2 `network` allowlist is what pins the chain.
 */
function gateX402SourceIdentity(
  source: X402AgentPaymentSourceRow,
  environment: "Preprod" | "Mainnet",
):
  | { status: "ok"; payTo: string; caip2Network: string }
  | { status: "dropped"; reason: X402ListingDropReason } {
  const payTo = source.payTo?.trim() ?? "";
  if (!payTo) {
    return { status: "dropped", reason: "missing_pay_to" };
  }
  if (!EVM_ADDRESS_PATTERN.test(payTo)) {
    return { status: "dropped", reason: "malformed_pay_to" };
  }
  const scheme = source.scheme?.trim().toLowerCase();
  if (!X402_SUPPORTED_SCHEMES.some((supported) => supported === scheme)) {
    return { status: "dropped", reason: "unsupported_scheme" };
  }
  if (!isX402NetworkAllowed(source.network, environment)) {
    return { status: "dropped", reason: "network_not_allowed" };
  }
  return {
    status: "ok",
    payTo,
    caip2Network: source.network.trim().toLowerCase(),
  };
}

/**
 * Why an agent was not advertised, so the route can report which gate emptied a
 * listing. Also carries the one non-drop tally, `unpriced_dynamic_preview`.
 */
export type X402ListingDropReason =
  | "invalid_discovery_url"
  | "no_payment_source"
  | "pricing_not_fixed"
  | "pricing_not_dynamic"
  | "missing_pay_to"
  | "malformed_pay_to"
  | "unsupported_scheme"
  | "network_not_allowed"
  | "no_amount_rows"
  | "missing_decimals"
  | "not_buy_side_ready"
  | "unpriced_asset"
  /**
   * CreditCost rows collide on one normalized unit (operator error). Never
   * tally as unpriced: adding another price row makes it worse.
   */
  | "pricing_misconfigured"
  | "conflicting_price"
  /**
   * Not a drop: the agent stays listed as a non-payable dynamic preview. A
   * network has buy-side-ready pairs but none has a price. Without this tally a
   * missing CreditCost row is silent for dynamic agents.
   */
  | "unpriced_dynamic_preview";

export type X402AgentListingResult =
  | { status: "listed"; paymentSources: X402FixedAgentPaymentSource[] }
  | { status: "dropped"; reason: X402ListingDropReason };

export type X402DynamicListingResult =
  | {
      status: "listed";
      isPayable: boolean;
      /**
       * True when a source is non-payable because its network has ready pairs
       * but none is priced. Implies `isPayable: false`.
       */
      hasUnpricedReadyPair: boolean;
      paymentSources: X402DynamicAgentPaymentSource[];
    }
  | { status: "dropped"; reason: X402ListingDropReason };

export type X402AgentPricingListingResult =
  | {
      status: "listed";
      pricingType: "fixed";
      isPayable: true;
      paymentSources: X402FixedAgentPaymentSource[];
    }
  | {
      status: "listed";
      pricingType: "dynamic";
      isPayable: boolean;
      /** See {@link X402DynamicListingResult} — carried through verbatim. */
      hasUnpricedReadyPair: boolean;
      paymentSources: X402DynamicAgentPaymentSource[];
    }
  | {
      status: "listed";
      pricingType: "mixed";
      isPayable: boolean;
      /** See {@link X402DynamicListingResult} — carried through verbatim. */
      hasUnpricedReadyPair: boolean;
      paymentSources: Array<
        X402FixedAgentPaymentSource | X402DynamicAgentPaymentSource
      >;
    }
  | { status: "dropped"; reason: X402ListingDropReason };

/**
 * Maps an x402 agent's registered payment sources to the listing response, or
 * reports why the agent must be dropped (PR1-SPEC §2, fail closed).
 *
 * Listed ⇒ payable is a per-agent promise: EVERY advertised source must pass
 * every gate, because the agent, not Soko, picks which source its 402 demands.
 */
export function buildX402AgentPaymentSources(
  paymentSources: readonly X402AgentPaymentSourceRow[],
  context: X402ListingGateContext,
): X402AgentListingResult {
  // No advertised source at all is "not payable now", not "free".
  if (paymentSources.length === 0) {
    return { status: "dropped", reason: "no_payment_source" };
  }

  // Keyed by the (payTo, network, asset) triple the pay endpoint resolves a
  // demand against. Agent-wide: the pay side stops at the first source with a
  // matching asset, so a repeat in a second source is just as ambiguous.
  const advertisedByTriple = new Map<string, X402FixedAgentPaymentSource>();
  const listed: X402FixedAgentPaymentSource[] = [];
  for (const source of paymentSources) {
    if (source.pricingType !== PricingType.FIXED) {
      return { status: "dropped", reason: "pricing_not_fixed" };
    }
    const identity = gateX402SourceIdentity(source, context.network);
    if (identity.status === "dropped") {
      return identity;
    }
    // A FIXED source whose amount rows are momentarily gone (registry replay
    // deletes and recreates them) has no advertised price to verify against.
    if (source.amounts.length === 0) {
      return { status: "dropped", reason: "no_amount_rows" };
    }
    const { payTo, caip2Network } = identity;
    for (const amount of source.amounts) {
      // Registry sanity only: an amount with no recorded scale is malformed. The
      // value never reaches the charge (see `decimals` below).
      if (amount.decimals === null) {
        return { status: "dropped", reason: "missing_decimals" };
      }
      // One canonical spelling for gates, dedupe and the advertised entry: a
      // padded unit must not count as a second asset.
      const asset = amount.unit.trim().toLowerCase();
      const readySource = findX402ReadySource(
        caip2Network,
        asset,
        context.readySources,
      );
      if (!readySource) {
        return { status: "dropped", reason: "not_buy_side_ready" };
      }
      // The node's scale for this pair, NEVER the agent's `amount.decimals`. The
      // scale divides the charge: an agent registering 18 for 6-decimals USDC
      // would be charged 10^12 too little while Soko's wallet signs away the real
      // token, and the pay ceiling compares against that same agent amount.
      const decimals = readySource.decimals;
      let cents: bigint;
      try {
        // The ready pair travels as one argument so an asset cannot be priced
        // with another's scale.
        cents = calculateCentsFromX402Amount(
          { pair: readySource, amount: amount.amount.toString() },
          context.creditCosts,
        );
      } catch (error) {
        // Anything but the helper's own 422s is a misconfiguration. The pay path
        // re-runs this code, so only this report reaches an operator.
        if (reportX402PricingMisconfiguration(error)) {
          return { status: "dropped", reason: "pricing_misconfigured" };
        }
        return { status: "dropped", reason: "unpriced_asset" };
      }
      const advertised: X402FixedAgentPaymentSource = {
        caip2Network,
        asset,
        decimals,
        payTo,
        amount: amount.amount.toString(),
        credits: convertCentsToCredits(cents),
      };
      const tripleKey = toAdvertisedPriceKey(advertised);
      const alreadyAdvertised = advertisedByTriple.get(tripleKey);
      if (alreadyAdvertised) {
        if (
          alreadyAdvertised.amount !== advertised.amount ||
          alreadyAdvertised.decimals !== advertised.decimals
        ) {
          // The pay endpoint resolves a triple to one amount row, so which of two
          // prices applies would be arbitrary. Fail closed on the whole agent.
          // `decimals` cannot differ today; the check guards the invariant.
          return { status: "dropped", reason: "conflicting_price" };
        }
        // Ingestion permits duplicate units within one source; rows that agree are
        // one advertised price.
        continue;
      }
      advertisedByTriple.set(tripleKey, advertised);
      listed.push(advertised);
    }
  }

  // Unreachable via the gates above (a source with no amount rows already
  // dropped), but the response schema requires at least one advertised source,
  // so an empty list is a drop rather than a 500 on the way out.
  if (listed.length === 0) {
    return { status: "dropped", reason: "no_amount_rows" };
  }
  return { status: "listed", paymentSources: listed };
}

/**
 * Builds dynamic listings for authenticated discovery callers.
 *
 * Dynamic sources have no registered asset or amount: their runtime 402 is the
 * quote. A source is marked payable when its network has at least one node-ready
 * asset with a configured credit price. The pay endpoint still verifies the
 * actual demanded asset and requires maxCredits before charging. Sources stay
 * visible as non-payable previews when readiness is absent.
 */
export function buildX402DynamicAgentPaymentSources(
  paymentSources: readonly X402AgentPaymentSourceRow[],
  context: X402ListingGateContext,
): X402DynamicListingResult {
  if (paymentSources.length === 0) {
    return { status: "dropped", reason: "no_payment_source" };
  }
  if (
    paymentSources.some((source) => source.pricingType !== PricingType.DYNAMIC)
  ) {
    return { status: "dropped", reason: "pricing_not_dynamic" };
  }

  const listed: X402DynamicAgentPaymentSource[] = [];
  // Ingestion permits repeating a source at distinct sourceIndex values; a
  // repeat is one preview. `payTo` is case-folded as in `toAdvertisedPriceKey`.
  const advertisedByPair = new Set<string>();
  let isPayable = true;
  let hasUnpricedReadyPair = false;
  for (const source of paymentSources) {
    const identity = gateX402SourceIdentity(source, context.network);
    if (identity.status === "dropped") {
      return identity;
    }
    const { payTo, caip2Network } = identity;
    const pairKey = `${payTo.toLowerCase()}|${caip2Network}`;
    if (advertisedByPair.has(pairKey)) {
      continue;
    }
    advertisedByPair.add(pairKey);
    // Probe every matching pair, not `.some()`: this probe is a misconfigured
    // pair's only pre-pay signal. One healthy priced pair still makes the source
    // payable.
    let hasPricedReadyAsset = false;
    let sawUnpricedReadyPair = false;
    for (const readySource of context.readySources) {
      // Normalized like `findX402ReadySource`, so this probe cannot disagree
      // with the fixed gate.
      if (readySource.caip2Network.trim().toLowerCase() !== caip2Network) {
        continue;
      }
      try {
        calculateCentsFromX402Amount(
          { pair: readySource, amount: "1" },
          context.creditCosts,
        );
        hasPricedReadyAsset = true;
      } catch (error) {
        // A plain 422 (no positive CreditCost row) is not reported; it feeds the
        // route's `unpriced_dynamic_preview` tally.
        if (!reportX402PricingMisconfiguration(error)) {
          sawUnpricedReadyPair = true;
        }
      }
    }
    // Flagged only when "ready but unpriced" is WHY this source is not
    // payable — a healthy pair alongside an unpriced one is a payable source
    // and must not tally as a problem.
    if (!hasPricedReadyAsset && sawUnpricedReadyPair) {
      hasUnpricedReadyPair = true;
    }
    isPayable &&= hasPricedReadyAsset;

    listed.push({
      pricingType: "dynamic",
      caip2Network,
      payTo,
    });
  }

  return {
    status: "listed",
    isPayable,
    hasUnpricedReadyPair,
    paymentSources: listed,
  };
}

/**
 * Builds the complete agent-level listing without assuming every source uses
 * one pricing mode. Registry pricing belongs to each source, and the payment
 * verifier deliberately supports overlapping FIXED and DYNAMIC registrations
 * while preserving the stronger fixed ceiling.
 */
export function buildX402AgentPricingListing(
  paymentSources: readonly X402AgentPaymentSourceRow[],
  context: X402ListingGateContext,
): X402AgentPricingListingResult {
  if (paymentSources.length === 0) {
    return { status: "dropped", reason: "no_payment_source" };
  }
  if (
    paymentSources.some(
      (source) =>
        source.pricingType !== PricingType.FIXED &&
        source.pricingType !== PricingType.DYNAMIC,
    )
  ) {
    return { status: "dropped", reason: "pricing_not_fixed" };
  }

  const fixedSources = paymentSources.filter(
    (source) => source.pricingType === PricingType.FIXED,
  );
  const dynamicSources = paymentSources.filter(
    (source) => source.pricingType === PricingType.DYNAMIC,
  );

  if (dynamicSources.length === 0) {
    const fixed = buildX402AgentPaymentSources(fixedSources, context);
    return fixed.status === "listed"
      ? {
          status: "listed",
          pricingType: "fixed",
          isPayable: true,
          paymentSources: fixed.paymentSources,
        }
      : fixed;
  }
  if (fixedSources.length === 0) {
    const dynamic = buildX402DynamicAgentPaymentSources(
      dynamicSources,
      context,
    );
    return dynamic.status === "listed"
      ? {
          status: "listed",
          pricingType: "dynamic",
          isPayable: dynamic.isPayable,
          hasUnpricedReadyPair: dynamic.hasUnpricedReadyPair,
          paymentSources: dynamic.paymentSources,
        }
      : dynamic;
  }

  const fixed = buildX402AgentPaymentSources(fixedSources, context);
  if (fixed.status === "dropped") {
    return fixed;
  }
  const dynamic = buildX402DynamicAgentPaymentSources(dynamicSources, context);
  if (dynamic.status === "dropped") {
    return dynamic;
  }
  return {
    status: "listed",
    pricingType: "mixed",
    isPayable: dynamic.isPayable,
    // Always false while each environment allows one network. Propagated so a
    // larger allowlist keeps the tally; whoever grows it adds that test.
    hasUnpricedReadyPair: dynamic.hasUnpricedReadyPair,
    paymentSources: [...fixed.paymentSources, ...dynamic.paymentSources],
  };
}

/**
 * Identity of an advertised price: the `(payTo, network, asset)` triple a 402
 * demand is matched on. Only `payTo` is case-folded here: it is advertised in
 * its registry (checksummed) spelling and the pay side compares it
 * case-insensitively. Normalizing more here than in the advertised value would
 * let the gates and the dedupe disagree.
 */
function toAdvertisedPriceKey(advertised: X402FixedAgentPaymentSource): string {
  return [
    advertised.payTo.toLowerCase(),
    advertised.caip2Network,
    advertised.asset,
  ].join("|");
}
