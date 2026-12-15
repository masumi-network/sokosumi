"use client";

import { useCoreNetworkHydration } from "@/hooks/effects/use-core-network-hydration";
import { useNetworkSync } from "@/hooks/effects/use-network-sync";

interface CoreNetworkHydratorProps {
  workspaceId: string;
}

/**
 * Rendered only when the server decided this request is a Preprod request
 * (`getRequestNetwork`), as an earlier sibling of the chrome like
 * `AuthSessionHydrator`. For Mainnet nothing is rendered.
 */
export function CoreNetworkHydrator({ workspaceId }: CoreNetworkHydratorProps) {
  useCoreNetworkHydration(workspaceId);
  return null;
}

/** Mounted only when Preprod is active or permitted in the active Workspace. */
export function NetworkSync({
  receivedWorkspaceId,
}: {
  receivedWorkspaceId: string | null;
}) {
  useNetworkSync(receivedWorkspaceId);
  return null;
}
