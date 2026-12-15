import {
  createPaymentClient,
  createRegistryClient,
} from "@sokosumi/masumi/clients";
import { err } from "neverthrow";
import { getEnv } from "@/config/env";
import { masumiConfiguration } from "@/config/masumi";
import { masumiPaymentWritesAllowed } from "@/helpers/mainnet-masumi-payment";
import { mainnetPaymentRefusal } from "@/lib/masumi-payment-runtime";
import { type Network, requireNetworkOn } from "@/lib/network";

type Payment = ReturnType<typeof createPaymentClient>;

function readOnlyPayment(payment: Payment): Payment {
  const refusePurchase = async () =>
    err({ kind: "permanent" as const, message: mainnetPaymentRefusal() });

  function readiness(
    group: ReturnType<Payment["beginX402Readiness"]>,
  ): typeof group {
    return {
      getX402AvailableNetworks: group.getX402AvailableNetworks,
      getX402KeySpendCaps: group.getX402KeySpendCaps,
      getX402PurchasingWallets: group.getX402PurchasingWallets,
      getX402WalletBalances: group.getX402WalletBalances,
      payX402: async () =>
        err({ kind: "refused" as const, message: mainnetPaymentRefusal() }),
    };
  }

  return {
    ...readiness(payment),
    beginX402Readiness: () => readiness(payment.beginX402Readiness()),
    getPurchaseByBlockchainIdentifier:
      payment.getPurchaseByBlockchainIdentifier,
    getPurchasesDiff: payment.getPurchasesDiff,
    getCardanoV2RailReadiness: payment.getCardanoV2RailReadiness,
    listX402OutboundAttempts: payment.listX402OutboundAttempts,
    resolveMasumiTaskPaymentPurchase: payment.resolveMasumiTaskPaymentPurchase,
    createPurchase: refusePurchase,
    createPurchaseFromMasumiTaskPayment: refusePurchase,
    requestRefund: async () => err(mainnetPaymentRefusal()),
  };
}

function createClients(network: Network) {
  const env = getEnv();
  const config = masumiConfiguration(env, network);
  if (config.missing) {
    throw new Error(
      `Masumi configuration for ${network} is incomplete: ${config.missing.join(", ")}`,
    );
  }
  const rail = network === "mainnet" ? "Mainnet" : "Preprod";
  const payment = createPaymentClient(
    rail,
    config.paymentUrl,
    config.paymentKey,
  );
  return {
    payment: {
      ...(masumiPaymentWritesAllowed({ network })
        ? payment
        : readOnlyPayment(payment)),
      network,
    },
    registry: {
      ...createRegistryClient(rail, config.registryUrl, config.registryKey),
      network,
    },
  } as const;
}

const clients = new Map<Network, ReturnType<typeof createClients>>();

export function masumiClients(network: Network) {
  requireNetworkOn(network);
  const existing = clients.get(network);
  if (existing) return existing;
  const pair = createClients(network);
  clients.set(network, pair);
  return pair;
}

export function requireSameMasumiNetwork(
  scope: { readonly network: Network },
  client: { readonly network: Network },
) {
  if (scope.network !== client.network) {
    throw new Error("Masumi client does not belong to this Network scope");
  }
}
