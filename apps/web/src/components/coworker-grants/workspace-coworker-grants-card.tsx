import { getTranslations } from "next-intl/server";
import { CoreAuthReadRetry } from "@/components/auth/core-auth-read-retry";
import { isOrganizationOwnerOrAdmin } from "@/lib/helpers/organization-member";
import { coworkerGrantService } from "@/lib/services/coworker-grant.service";
import { userService } from "@/lib/services/user.service";
import { WorkspaceCoworkerGrantsClient } from "./workspace-coworker-grants-client";

interface WorkspaceCoworkerGrantsCardProps {
  organizationId: string | null;
  organizationSlug?: string | null;
}

export async function WorkspaceCoworkerGrantsCard({
  organizationId,
  organizationSlug,
}: WorkspaceCoworkerGrantsCardProps) {
  const t = await getTranslations("Components.CoworkerGrants");

  try {
    const workspaces = await userService.getMyWorkspaces();
    const workspace = workspaces?.workspaces.find((row) =>
      organizationId
        ? row.organizationId === organizationId
        : row.kind === "personal",
    );
    if (!workspace) {
      return null;
    }

    const [grants, policy] = await Promise.all([
      coworkerGrantService.listWorkspaceGrants(workspace.id),
      coworkerGrantService.getThirdPartyPolicy(workspace.id),
    ]);

    const canEdit =
      workspace.kind === "personal" ||
      isOrganizationOwnerOrAdmin(workspace.role ?? "");

    return (
      <WorkspaceCoworkerGrantsClient
        key={workspace.id}
        workspaceId={workspace.id}
        organizationSlug={organizationSlug}
        initialPolicy={policy.thirdPartyCoworkerTaskPolicy}
        grants={grants}
        canEdit={canEdit}
      />
    );
  } catch (error) {
    console.error("Failed to load coworker safety grants", error);
    return (
      <CoreAuthReadRetry
        title={t("title")}
        description={t("loadError")}
        retryLabel={t("retry")}
      />
    );
  }
}
