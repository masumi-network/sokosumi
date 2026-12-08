"use client";

import { type Coworker, getCoworkers } from "@sokosumi/core-client";
import { getBrowserCoreClient } from "@/lib/clients/core.browser.client";
import { driveStoreForActiveWorkspace } from "@/lib/utils/drive-file-list.client";
import { useScopedQuery } from "@/queries/scoped-queries";

const NO_COWORKERS: Coworker[] = [];

/**
 * Loads available task-capable coworkers for `DriveTasksFilters`, keyed on the
 * active Drive store so one workspace's coworkers never show under another.
 */
export function useDriveTasksFilterCoworkers(
  activeOrganizationId: string | null,
): Coworker[] {
  const coworkers = useScopedQuery({
    scope: driveStoreForActiveWorkspace(activeOrganizationId),
    // Outside `driveQueryKeys`, so `invalidateDrive` never rereads it after a
    // file write.
    queryKey: ["drive-tasks-filter-coworkers"],
    queryFn: async ({ signal }) => {
      const response = await getCoworkers({
        client: getBrowserCoreClient(),
        query: { scope: "available", capability: ["tasks"] },
        signal,
      });
      return response.data?.data ?? NO_COWORKERS;
    },
    // Reads on every mount, Activity reveal, and key change (A -> B -> A
    // reads A again), as the effect did. Never on focus (wrapper default) or
    // reconnect.
    staleTime: 0,
    refetchOnReconnect: false,
  });
  return coworkers.data ?? NO_COWORKERS;
}
