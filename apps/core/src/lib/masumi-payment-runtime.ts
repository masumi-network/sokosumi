import { isProductionPaymentRuntime } from "@/config/masumi-payment-writes";
import { createCoreLogger, emitCoreError } from "@/lib/evlog";

const LOGGED = Symbol.for("sokosumi.core.masumi-payment-runtime-logged");
const scope = globalThis as { [LOGGED]?: true };

function paymentRuntimeSignals() {
  return {
    productionPaymentRuntime: isProductionPaymentRuntime(),
    nodeEnvIsProduction: process.env.NODE_ENV === "production",
    platformEnvAbsentOrProduction:
      process.env.VERCEL_ENV === undefined ||
      process.env.VERCEL_ENV === "production",
    ciAbsent: process.env.CI === undefined,
  };
}

export function logMasumiPaymentRuntime() {
  if (scope[LOGGED]) return;
  scope[LOGGED] = true;

  const signals = paymentRuntimeSignals();
  const log = createCoreLogger({
    operation: "masumi_payment_runtime",
    ...signals,
  });
  if (
    signals.nodeEnvIsProduction &&
    process.env.VERCEL_ENV === undefined &&
    signals.ciAbsent
  ) {
    log.setLevel("error");
  }
  log.emit();
}

export function mainnetPaymentRefusal() {
  const message = "Mainnet payment writes require production";
  const signals = paymentRuntimeSignals();
  if (
    signals.nodeEnvIsProduction &&
    signals.platformEnvAbsentOrProduction &&
    !signals.ciAbsent
  ) {
    try {
      emitCoreError(
        { operation: "masumi_mainnet_payment_refused", ...signals },
        { message },
      );
    } catch {
      // The refusal also applies when logging is unavailable.
    }
  }
  return message;
}
