import type { Job, MemberWithOrganization } from "@sokosumi/core-client";
import { HydrationBoundary } from "@tanstack/react-query";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { JobDetailsModal } from "@/app/agents/[agentId]/jobs/components/job-details-modal";
import { AutoContextSwitch } from "@/app/components/auto-context-switch";
import { NetworkNotFoundOffer } from "@/components/network/network-not-found-offer.client";
import { CoreNetworkProvider } from "@/contexts/core-network-context";
import { userService } from "@/lib/services/user.service";
import { resolveAccountName } from "@/lib/utils/account-name";

import { loadJobDetails } from "./load-job-details";

export interface JobDetailsPresentationProps {
  job: Job;
  organizations: MemberWithOrganization[];
  hasPersonalWorkspace: boolean;
  personalWorkspaceLabel: string;
  projectName: string | null;
  readOnly: boolean;
}

export async function JobDetailsLoader({
  agentId,
  jobId,
  modal = false,
  children,
}: {
  agentId: string;
  jobId: string;
  modal?: boolean;
  children: (props: JobDetailsPresentationProps) => ReactNode;
}) {
  const [jobDetails, members, tOrganizationSwitcher, tJobs] = await Promise.all(
    [
      loadJobDetails({ agentId, jobId }),
      userService.getMyMembersWithOrganizations(),
      getTranslations("Components.OrganizationSwitcher"),
      getTranslations("App.Agents.Jobs"),
    ],
  );
  if ("notFoundOnNetwork" in jobDetails) {
    const offer = (
      <NetworkNotFoundOffer kind="job" network={jobDetails.network} />
    );
    if (!modal) return offer;
    return (
      <JobDetailsModal agentId={agentId} jobId={jobId}>
        {offer}
      </JobDetailsModal>
    );
  }
  const {
    activeOrganizationId,
    dehydratedState,
    job,
    hasPersonalWorkspace,
    personalWorkspaceLabel,
    projectName,
    readOnly,
  } = jobDetails;
  const targetOrganizationId = job.workspace.organizationId ?? null;
  const targetAccountName = resolveAccountName(
    targetOrganizationId,
    members,
    tOrganizationSwitcher("personalAccount"),
  );
  const personalWorkspaceMoveLabel =
    personalWorkspaceLabel ?? tOrganizationSwitcher("personalAccount");

  return (
    <CoreNetworkProvider key={jobDetails.network} network={jobDetails.network}>
      <HydrationBoundary state={dehydratedState}>
        <AutoContextSwitch
          activeOrganizationId={activeOrganizationId}
          targetOrganizationId={targetOrganizationId}
          successMessage={tJobs("switchedWorkspace", {
            account: targetAccountName,
          })}
        />
        {children({
          job,
          organizations: members,
          hasPersonalWorkspace,
          personalWorkspaceLabel: personalWorkspaceMoveLabel,
          projectName,
          readOnly,
        })}
      </HydrationBoundary>
    </CoreNetworkProvider>
  );
}
