"use client";

import { useEffect, useState } from "react";

import { adsReturnError } from "../../components/ads";
import { connectReturnError } from "../../lib/connect-return";
import { cusoPath } from "../../lib/views";

/**
 * Reads a connection or ads return notice before stripping non-checkout query
 * parameters from the onboarding URL, while keeping `?project=` pinned.
 */
export function useOnboardingReturnNotice(
  returnedFromCheckout: boolean,
  projectId?: string | null,
): string | null {
  // Why a connection came back without an account, read before the query goes.
  const [returnNotice, setReturnNotice] = useState<string | null>(null);

  // The connection redirect's query has been read; a reload routes from Core.
  useEffect(() => {
    if (window.location.pathname.startsWith("/design-system/onboarding/"))
      return;
    const notice =
      connectReturnError(
        new URLSearchParams(window.location.search).get("connect"),
      ) ?? adsReturnError();
    if (notice) {
      setReturnNotice((current) => current ?? notice);
    }
    // Polar's return address stays, so a reload keeps confirming the payment.
    if (!returnedFromCheckout) {
      const target = cusoPath("today", projectId);
      const current = `${window.location.pathname}${window.location.search}`;
      if (current !== target) {
        window.history.replaceState(null, "", target);
      }
    }
  }, [projectId, returnedFromCheckout]);

  return returnNotice;
}
