"use client";

import { useLayoutEffect } from "react";
import { setHydratedPreprodWorkspaceId } from "@/lib/clients/browser-network";

/**
 * Hands the server's Network decision to the browser Core client before
 * paint, so the first request of the page already carries it. Only rendered
 * for Preprod; the value goes back to Mainnet when the frame unmounts.
 */
export function useCoreNetworkHydration(workspaceId: string): void {
  useLayoutEffect(() => {
    setHydratedPreprodWorkspaceId(workspaceId);
    return () => setHydratedPreprodWorkspaceId(null);
  }, [workspaceId]);
}
