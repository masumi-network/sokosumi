"use client";

import { useTranslations } from "next-intl";
import { useWorkspaceSwitcherState } from "@/app/components/workspace-switcher/workspace-switcher.client";
import { Button } from "@/components/ui/button";

/**
 * Under the Company rows in a Personal workspace: says where they live and,
 * when there is no organization yet, opens the wizard. With one, the
 * Workspace switcher is the way there.
 */
export function CompanyOrganizationNote() {
  const t = useTranslations("App.Sidebar.Content.MenuItems");
  const { organizationWorkspaces, openCreateWorkspace, isBusy } =
    useWorkspaceSwitcherState();

  return (
    <div className="text-muted-foreground mx-2 mt-2 flex flex-col gap-2 rounded-md border p-3 text-xs">
      <p>{t("companyNote")}</p>
      {organizationWorkspaces.length === 0 ? (
        <Button
          size="sm"
          disabled={isBusy}
          onClick={(event) => openCreateWorkspace(event.currentTarget)}
        >
          {t("companyCreateOrganization")}
        </Button>
      ) : null}
    </div>
  );
}
