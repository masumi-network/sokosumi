import { getEnv, isProductionEnvironment } from "@/config/env";

export function isProductionPaymentRuntime(): boolean {
  if (process.env.NODE_ENV === "test") return false;
  return (
    isProductionEnvironment(getEnv()) &&
    !/^(1|true|on|yes)$/i.test(process.env.CI?.trim() ?? "")
  );
}
