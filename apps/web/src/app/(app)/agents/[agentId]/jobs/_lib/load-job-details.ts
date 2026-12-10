import type { Job, SokosumiNetwork } from "@sokosumi/core-client";
import { dehydrate } from "@tanstack/react-query";
import { notFound } from "next/navigation";
import { cache } from "react";
import { getSession } from "@/lib/auth/auth.server";
import { CoreApiRequestError, coreClient } from "@/lib/clients/core.client";
import {
  getNotFoundOfferNetwork,
  getRequestNetwork,
} from "@/lib/network/request-network.server";
import { projectService } from "@/lib/services/project.service";
import { userService } from "@/lib/services/user.service";
import { getQueryClient } from "@/queries/get-query-client";
import { getJobQueryKey } from "@/queries/jobs";

interface LoadJobDetailsParams {
  agentId: string;
  jobId: string;
}

interface LoadJobDetailsResult {
  network: SokosumiNetwork;
  activeOrganizationId: string | null;
  dehydratedState: ReturnType<typeof dehydrate>;
  job: Job;
  hasPersonalWorkspace: boolean;
  personalWorkspaceLabel: string | null;
  projectName: string | null;
  readOnly: boolean;
}

const getCachedJob = cache(async (jobId: string) => {
  try {
    const response = await coreClient.getJobById(jobId);
    // Core `Job` is consumed as-is; the generated client transformers already
    // revive its `Date` fields. The same shape is seeded into the query cache
    // below, matching what the `getJob` server action returns on refetch.
    return response.data;
  } catch (error) {
    if (error instanceof CoreApiRequestError && error.status === 404) {
      return null;
    }

    throw error;
  }
});

export async function loadJobDetails({
  agentId,
  jobId,
}: LoadJobDetailsParams): Promise<
  LoadJobDetailsResult | { notFoundOnNetwork: true; network: SokosumiNetwork }
> {
  const session = await getSession();
  if (!session) {
    notFound();
  }

  const { network } = await getRequestNetwork();
  const job = await getCachedJob(jobId);
  if (!job || job.agent.id !== agentId) {
    const offer = await getNotFoundOfferNetwork(session);
    if (!offer) notFound();
    return { notFoundOnNetwork: true, network: offer };
  }

  const queryClient = getQueryClient();
  queryClient.setQueryData(getJobQueryKey(jobId, network), job);
  const [project, workspaceAccess] = await Promise.all([
    job.projectId
      ? projectService.getProjectById(job.projectId)
      : Promise.resolve(null),
    userService.getWorkspaceAccess(),
  ]);

  return {
    network,
    activeOrganizationId: session.session.activeOrganizationId ?? null,
    dehydratedState: dehydrate(queryClient),
    job,
    hasPersonalWorkspace: workspaceAccess?.hasPersonalWorkspace ?? false,
    personalWorkspaceLabel:
      session.user.name?.trim() || session.user.email?.trim() || null,
    projectName: project?.name ?? null,
    readOnly: job.ownerId !== null && job.ownerId !== session.user.id,
  };
}
