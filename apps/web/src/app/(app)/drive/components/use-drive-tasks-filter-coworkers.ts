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
    // One read per mount, Activity reveal, and key, as the effect did; the
    // last answer for this key shows meanwhile. No focus or reconnect reads.
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnMount: "always",
  });
  return coworkers.data ?? NO_COWORKERS;
}
