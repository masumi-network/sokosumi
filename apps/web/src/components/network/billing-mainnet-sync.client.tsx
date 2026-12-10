"use client";

import { useBillingMainnetSync } from "@/hooks/effects/use-billing-mainnet-sync";

export function BillingMainnetSync() {
  useBillingMainnetSync();
  return null;
}
