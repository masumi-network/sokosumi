import type { SokosumiNetwork } from "@sokosumi/core-client";
import type { Session } from "@sokosumi/utils";
import { queryOptions } from "@tanstack/react-query";
import { getJob } from "@/lib/actions/job/get-job.action";
import { UnAuthenticatedError } from "@/lib/auth/errors";
import { MAINNET } from "@/lib/network/network-choice";
import {
  NETWORK_QUERY_CHANGED_DIGEST,
  networkQueryKey,
} from "@/lib/network/network-query-key";

export const getJobQueryKey = (
  jobId: string,
  network: SokosumiNetwork = MAINNET,
) => networkQueryKey(network, ["jobs", jobId]);

/**
 * Tanstack query options to get the job by job id.
 * This function must be called from a client component (e.g. with `useQuery` hook from tanstack query)
 *
 * @param jobId - The ID of the job to fetch
 * @param session - The session to use to fetch the job
 * @returns The query options for the job
 */
export const getJobQueryOptions = (
  jobId: string,
  session: Session | null,
  network: SokosumiNetwork = MAINNET,
) =>
  queryOptions({
    queryKey: getJobQueryKey(jobId, network),
    refetchOnWindowFocus: false,
    queryFn: async (context) => {
      if (!session) {
        throw new UnAuthenticatedError();
      }

      // `getJob` is a server action returning the core `Job` DTO. React's
      // RSC serializer transports its `Date` fields natively, so no superjson
      // round-trip is needed. It throws `UnAuthenticatedError` on 401 (which
      // this query relies on) and a generic `Error` otherwise.
      try {
        return await getJob({ jobId, expectedNetwork: network });
      } catch (error) {
        if (
          error &&
          typeof error === "object" &&
          "digest" in error &&
          error.digest === NETWORK_QUERY_CHANGED_DIGEST
        ) {
          void context.client.cancelQueries({
            queryKey: context.queryKey,
            exact: true,
          });
        }
        throw error;
      }
    },
  });
