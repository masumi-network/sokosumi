import { isProductionPaymentRuntime } from "@/config/masumi-payment-writes";
import { createCoreLogger } from "@/lib/evlog";

const LOGGED = Symbol.for("sokosumi.core.masumi-payment-runtime-logged");
const scope = globalThis as { [LOGGED]?: true };

export function logMasumiPaymentRuntime() {
  if (scope[LOGGED]) return;
  scope[LOGGED] = true;

  createCoreLogger({
    operation: "masumi_payment_runtime",
    productionPaymentRuntime: isProductionPaymentRuntime(),
    nodeEnvIsProduction: process.env.NODE_ENV === "production",
    platformEnvAbsentOrProduction:
      process.env.VERCEL_ENV === undefined ||
      process.env.VERCEL_ENV === "production",
    ciAbsent: process.env.CI === undefined,
  }).emit();
}
