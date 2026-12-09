"use client";

import { Building2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useWorkspaceSwitcherState } from "@/app/components/workspace-switcher/workspace-switcher.client";
import { EmptyState } from "@/components/common/empty-state";
import { Button } from "@/components/ui/button";

/**
 * Company pages in a personal workspace. Offers the way out the copy names:
 * create an organization when there is none, switch when there is exactly
 * one. With several, the workspace switcher is the place to choose.
 */
export function PersonalWorkspaceEmptyState() {
  const t = useTranslations("App.Company");
  const {
    organizationWorkspaces,
    openCreateWorkspace,
    selectWorkspace,
    isBusy,
    isPending,
  } = useWorkspaceSwitcherState();
  const [organization, ...others] = organizationWorkspaces;

  let action = null;
  if (!organization) {
    action = (
      <Button
        onClick={(event) => openCreateWorkspace(event.currentTarget)}
        disabled={isBusy}
      >
        {t("createOrganization")}
      </Button>
    );
  } else if (others.length === 0) {
    action = (
      <Button
        onClick={() => selectWorkspace(organization.id)}
        loading={isPending}
        disabled={isBusy}
      >
        {t("switchTo", { name: organization.name })}
      </Button>
    );
  }

  return (
    <EmptyState
      icon={Building2}
      title={t("personalWorkspaceTitle")}
      description={t(
        organization ? "personalWorkspace" : "personalWorkspaceNoOrganization",
      )}
      action={action}
    />
  );
}
