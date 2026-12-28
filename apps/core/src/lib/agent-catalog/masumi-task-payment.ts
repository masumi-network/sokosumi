import {
  AgentEntryType,
  AgentStatus,
  agentPricingInclude,
  PricingType,
} from "@sokosumi/database";
import { normalizeMasumiPaymentUnit } from "@sokosumi/masumi";

import { masumiClients } from "@/clients/masumi";
import { assertMasumiPaymentTimestamps } from "@/helpers/coworker-credit-safety";
import { unprocessableEntity } from "@/helpers/error";
import { isV2MasumiTaskPayment } from "@/helpers/masumi-task-payment";
import { chargesCredits } from "@/lib/credits/policy";
import type { NetworkScope } from "@/lib/db/network-scope";
import type { AuthenticationContext } from "@/middleware/auth";

import {
  AGENT_PRICING_READ_TRANSACTION_OPTIONS,
  cardanoV2PaymentSourcesOnRail,
  getCardanoV2ReadySources,
  isCardanoV2SourceReady,
} from "./availability";
import { aggregateAmountsByUnit, isV2HireAgent } from "./hire";

export interface MasumiTaskPaymentCandidate {
  agentIdentifier: string;
  sellerVkey: string;
  submitResultTime: string;
  payByTime: string;
  unlockTime: string;
  externalDisputeUnlockTime: string;
  paymentSourceType?: "Web3CardanoV1" | "Web3CardanoV2";
  supportedPaymentSourceIndex?: number;
  Amounts: readonly { amount: string; unit: string }[];
  PaymentSource?: {
    network: "Preprod" | "Mainnet";
    smartContractAddress: string;
    policyId: string;
  };
}

export interface VerifiedMasumiTaskPaymentCatalog {
  agentId: string;
  agentName: string;
  sellerVkey: string;
}

function aggregateStringAmountsByUnit(
  rows: readonly { unit: string; amount: string }[],
): Map<string, bigint> {
  const sums = new Map<string, bigint>();
  for (const row of rows) {
    const unit = normalizeMasumiPaymentUnit(row.unit);
    sums.set(unit, (sums.get(unit) ?? 0n) + BigInt(row.amount));
  }
  return sums;
}

/**
 * Pre-debit catalog, pricing ceiling, payment-source, and timestamp verification
 * for a Task event's `masumiPayment`.
 *
 * Reads the Network's Agent + pricing + payment sources in a single
 * REPEATABLE READ snapshot before the caller opens its shared serializable
 * debit transaction, matching the x402 verification discipline.
 */
export async function verifyMasumiTaskPaymentCatalog(params: {
  scope: NetworkScope;
  authContext: AuthenticationContext;
  masumiPayment: MasumiTaskPaymentCandidate;
  now?: Date;
}): Promise<VerifiedMasumiTaskPaymentCatalog> {
  const { scope, authContext, masumiPayment, now } = params;

  assertMasumiPaymentTimestamps({
    authContext,
    network: scope.network,
    payByTime: masumiPayment.payByTime,
    submitResultTime: masumiPayment.submitResultTime,
    unlockTime: masumiPayment.unlockTime,
    externalDisputeUnlockTime: masumiPayment.externalDisputeUnlockTime,
    now,
  });

  const isV2Payment = isV2MasumiTaskPayment(masumiPayment);
  const readySources = isV2Payment
    ? await getCardanoV2ReadySources(scope.sharedDb, scope.network)
    : [];

  if (isV2Payment) {
    if (readySources.length === 0) {
      throw unprocessableEntity(
        "Cardano V2 payments are not enabled on this deployment",
      );
    }
    const paymentSource = masumiPayment.PaymentSource;
    if (!paymentSource) {
      throw unprocessableEntity(
        "V2 masumi payments must include PaymentSource with the seller's policyId and smartContractAddress",
      );
    }
    if (
      !isCardanoV2SourceReady(
        masumiPayment.agentIdentifier,
        paymentSource.smartContractAddress,
        readySources,
      )
    ) {
      throw unprocessableEntity(
        "The selected Cardano V2 payment source is not purchase-ready on this deployment",
      );
    }
  }

  const normalizedIdentifier = masumiPayment.agentIdentifier.toLowerCase();
  const [candidates] = await scope.netBatch(
    (db) => [
      db.agent.findMany({
        where: {
          blockchainIdentifier: {
            equals: normalizedIdentifier,
            mode: "insensitive",
          },
        },
        include: {
          ...agentPricingInclude,
          paymentSources: {
            where: cardanoV2PaymentSourcesOnRail(scope),
            include: { amounts: true },
            orderBy: { sourceIndex: "asc" },
          },
        },
      }),
    ],
    AGENT_PRICING_READ_TRANSACTION_OPTIONS.isolationLevel,
  );

  // Exact lowercase equality in JS guards against any ILIKE pattern quirk while
  // matching verbatim-case V1 rows and exact current V2 revisions.
  const agent = candidates.find(
    (candidate) =>
      candidate.blockchainIdentifier.toLowerCase() === normalizedIdentifier,
  );

  if (!agent) {
    throw unprocessableEntity(
      "Masumi payment agent is not listed in the catalog",
    );
  }
  if (agent.status !== AgentStatus.ONLINE) {
    throw unprocessableEntity("Masumi payment agent is not online");
  }
  if (agent.type !== AgentEntryType.STANDARD) {
    throw unprocessableEntity(
      "Masumi payment agent is not a standard Masumi agent",
    );
  }
  if (chargesCredits(scope.network) && !agent.isShown) {
    throw unprocessableEntity(
      "Masumi payment agent is not available on Mainnet",
    );
  }
  if (agent.pricing?.pricingType !== PricingType.FIXED) {
    throw unprocessableEntity("Masumi payment agent must have FIXED pricing");
  }

  const isV2Agent = isV2HireAgent(agent);
  if (isV2Payment !== isV2Agent) {
    throw unprocessableEntity(
      "Masumi payment rail does not match the registered agent",
    );
  }

  let registeredAmounts: { unit: string; amount: string }[];
  if (isV2Payment) {
    const paymentSource = masumiPayment.PaymentSource;
    if (!paymentSource) {
      throw unprocessableEntity(
        "V2 masumi payments must include PaymentSource with the seller's policyId and smartContractAddress",
      );
    }
    const targetAddress = paymentSource.smartContractAddress.toLowerCase();
    const matchingSources = agent.paymentSources.filter(
      (source) =>
        source.address.toLowerCase() === targetAddress &&
        isCardanoV2SourceReady(
          agent.blockchainIdentifier,
          source.address,
          readySources,
        ),
    );
    if (matchingSources.length === 0) {
      throw unprocessableEntity(
        "The selected Cardano V2 payment source is not registered for this agent",
      );
    }

    let selectedSource: (typeof matchingSources)[number] | undefined =
      matchingSources[0];
    if (matchingSources.length > 1) {
      if (masumiPayment.supportedPaymentSourceIndex === undefined) {
        throw unprocessableEntity(
          "supportedPaymentSourceIndex is required when multiple Cardano V2 payment sources exist for this agent",
        );
      }
      selectedSource = matchingSources.find(
        (source) =>
          source.sourceIndex === masumiPayment.supportedPaymentSourceIndex,
      );
      if (!selectedSource) {
        throw unprocessableEntity(
          "supportedPaymentSourceIndex does not match a registered Cardano V2 payment source for this agent",
        );
      }
    } else if (
      masumiPayment.supportedPaymentSourceIndex !== undefined &&
      selectedSource &&
      selectedSource.sourceIndex !== masumiPayment.supportedPaymentSourceIndex
    ) {
      throw unprocessableEntity(
        "supportedPaymentSourceIndex does not match the registered Cardano V2 payment source for this agent",
      );
    }

    if (
      !selectedSource ||
      selectedSource.pricingType !== PricingType.FIXED ||
      selectedSource.amounts.length === 0
    ) {
      throw unprocessableEntity(
        "The selected Cardano V2 payment source does not have fixed pricing",
      );
    }
    registeredAmounts = aggregateAmountsByUnit(selectedSource.amounts);
  } else {
    const fixedAmounts = agent.pricing.fixedPricing?.amounts ?? [];
    if (fixedAmounts.length === 0) {
      throw unprocessableEntity("Masumi payment agent has no fixed pricing");
    }
    registeredAmounts = aggregateAmountsByUnit(fixedAmounts);
  }

  const registeredByUnit = new Map(
    registeredAmounts.map((entry) => [entry.unit, BigInt(entry.amount)]),
  );
  const demandedByUnit = aggregateStringAmountsByUnit(masumiPayment.Amounts);
  for (const [unit, demandedAmount] of demandedByUnit) {
    const registeredAmount = registeredByUnit.get(unit);
    if (registeredAmount === undefined || demandedAmount > registeredAmount) {
      throw unprocessableEntity(
        "Masumi payment Amounts exceed the agent's registered fixed pricing",
      );
    }
  }

  // Bind sellerVkey to the Masumi registry's registered seller wallet for this
  // exact agentIdentifier so a third-party coworker cannot redirect escrow to
  // an attacker-controlled seller wallet while displaying a listed agent.
  const registryInfo = await masumiClients(
    scope.network,
  ).registry.getPaymentInformation(agent.blockchainIdentifier, {
    signal: AbortSignal.timeout(10_000),
  });
  if (registryInfo.isErr()) {
    throw unprocessableEntity(
      "Could not verify the registered Masumi seller wallet for this agent",
    );
  }
  const registeredSellerVkey = registryInfo.value.sellerWallet?.vkey?.trim();
  if (
    !registeredSellerVkey ||
    registeredSellerVkey.toLowerCase() !==
      masumiPayment.sellerVkey.trim().toLowerCase()
  ) {
    throw unprocessableEntity(
      "Masumi payment sellerVkey does not match the registered agent's seller wallet",
    );
  }

  return {
    agentId: agent.id,
    agentName: agent.name,
    sellerVkey: registeredSellerVkey,
  };
}
