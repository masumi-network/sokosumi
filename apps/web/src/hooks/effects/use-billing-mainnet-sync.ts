"use client";

import { useEffect } from "react";
import { useCoreNetwork } from "@/contexts/core-network-context";
import { PREPROD } from "@/lib/network/network-choice";

/** Reloads the document when a soft navigation to /billing leaves the shell on Preprod. */
export function useBillingMainnetSync(): void {
  const network = useCoreNetwork();

  useEffect(() => {
    if (network === PREPROD) {
      window.location.reload();
    }
  }, [network]);
}
