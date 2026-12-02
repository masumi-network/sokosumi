import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { isProductionPaymentRuntime } from "@/config/masumi-payment-writes";
import { forbidden, unprocessableEntity } from "@/helpers/error";
import { mainnetPaymentRefusal } from "@/lib/masumi-payment-runtime";
import { isNetworkRoutingEnabled, type Network } from "@/lib/network";

/** Jobs (ticket 25) and Coworker Task payments (ticket 29) still book on Mainnet. */
export function requireMainnetMasumiPayment(scope: {
  readonly network: Network;
}) {
  if (isNetworkRoutingEnabled() && scope.network !== "mainnet") {
    throw forbidden("This payment operation is only available on Mainnet", {
      kind: CORE_API_ERROR_KINDS.NETWORK_MISMATCH,
    });
  }
}

export function masumiPaymentWritesAllowed(scope: {
  readonly network: Network;
}) {
  // A refused Network scope throws on first access. Production keeps the caller's existing check.
  return isProductionPaymentRuntime() || scope.network === "preprod";
}

export function requireMasumiPaymentWrites(scope: {
  readonly network: Network;
}) {
  if (!masumiPaymentWritesAllowed(scope)) {
    throw unprocessableEntity(mainnetPaymentRefusal());
  }
}
