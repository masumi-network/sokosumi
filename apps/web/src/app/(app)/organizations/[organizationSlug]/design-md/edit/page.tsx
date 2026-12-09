import { MemberRole } from "@sokosumi/core-client";
import { getOrganizationMetadata } from "@sokosumi/utils";
import { getTranslations } from "next-intl/server";
import {
  DesignMdLoadError,
  fetchDesignMdMarkdown,
} from "@/components/design-md/design-md-edit-page-shared";
import { DesignMdEditor } from "@/components/design-md-editor/design-md-editor";
import { CoreApiRequestError, coreClient } from "@/lib/clients/core.client";
import { userService } from "@/lib/services/user.service";

interface OrganizationDesignMdEditPageProps {
  params: Promise<{ organizationSlug: string }>;
}

async function getMemberOrganizationBySlug(slug: string) {
  try {
    const response = await coreClient.getOrganizationBySlug(slug);
    return response?.data ?? null;
  } catch (error) {
    if (
      error instanceof CoreApiRequestError &&
      (error.status === 401 || error.status === 403)
    ) {
      return null;
    }
    throw error;
  }
}

export default async function OrganizationDesignMdEditPage({
  params,
}: OrganizationDesignMdEditPageProps) {
  const t = await getTranslations("App.DesignMd");
  const { organizationSlug } = await params;
  const normalizedSlug = decodeURIComponent(organizationSlug);
  // The DESIGN.md row that links here is on Company › Profile.
  const returnHref = "/company/profile";

  const organization = await getMemberOrganizationBySlug(normalizedSlug);
  const member = organization
    ? await userService.getMyMemberInOrganization(organization.id)
    : null;
  const isOwnerOrAdmin =
    member?.role === MemberRole.OWNER || member?.role === MemberRole.ADMIN;
  // Profile only shows its DESIGN.md to owners and admins, so everyone else
  // goes Home.
  if (!organization || !isOwnerOrAdmin) {
    return (
      <DesignMdLoadError
        backHref="/"
        backLabel={t("editBackToHome")}
        description={t("editNoAccessDescription")}
        title={t("editUnavailableTitle")}
      />
    );
  }

  const organizationMetadata = getOrganizationMetadata(organization.metadata);
  const designMdUrl = organizationMetadata.designMdUrl;

  // Reached after Remove (browser Back), from an old tab or a bookmark.
  if (!designMdUrl) {
    // Profile shows the active workspace, which may be another one.
    if ((await userService.getActiveOrganizationId()) !== organization.id) {
      return (
        <DesignMdLoadError
          backHref="/"
          backLabel={t("editBackToHome")}
          description={t("editNoFileOtherWorkspaceDescription", {
            name: organization.name,
          })}
          title={t("editNoFileTitle")}
        />
      );
    }
    return (
      <DesignMdLoadError
        backHref={returnHref}
        backLabel={t("editBackToProfile")}
        description={t("editNoFileDescription")}
        title={t("editNoFileTitle")}
      />
    );
  }

  const loadResult = await fetchDesignMdMarkdown(designMdUrl);

  if ("error" in loadResult) {
    return (
      <DesignMdLoadError
        backHref={returnHref}
        backLabel={t("editBackToProfile")}
        description={t("editLoadErrorDescription")}
        title={t("editLoadErrorTitle")}
      />
    );
  }

  return (
    <DesignMdEditor
      initialMarkdown={loadResult.markdown}
      owner={{ type: "organization", organizationId: organization.id }}
      returnHref={returnHref}
    />
  );
}
