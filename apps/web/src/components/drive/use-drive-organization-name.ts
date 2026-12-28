"use client";

import { getUsersByIdOrganizations } from "@sokosumi/core-client";
import { getBrowserCoreClient } from "@/lib/clients/core.browser.client";
import { useScopedQuery } from "@/queries/scoped-queries";

/**
 * Resolves the active organization's display name for the Drive root label,
 * reading again whenever the active organization or signed-in user changes.
 * `null` while loading, on failure, or without an organization, so another
 * workspace's name never shows under this one.
 */
export function useDriveOrganizationName(
  activeOrganizationId: string | null,
  userId: string | undefined,
): string | null {
  const organizationName = useScopedQuery({
    scope: userId ?? null,
    queryKey: ["drive-organization-name", activeOrganizationId],
    queryFn: async ({ signal }) => {
      const response = await getUsersByIdOrganizations({
        client: getBrowserCoreClient(),
        path: { id: userId ?? "" },
        signal,
      });
      const orgs = response.data?.data ?? [];
      return orgs.find((org) => org.id === activeOrganizationId)?.name ?? null;
    },
    enabled: Boolean(activeOrganizationId && userId),
    // Reads on every mount, Activity reveal, and key change (A -> B -> A
    // reads A again), as the effect did. Never on focus (wrapper default) or
    // reconnect.
    staleTime: 0,
    refetchOnReconnect: false,
  });
  return organizationName.data ?? null;
}
