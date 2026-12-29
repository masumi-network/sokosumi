import { redirect } from "next/navigation";
import { getPrivateCachedChatListChrome } from "@/app/components/private-sidebar-cache";
import { YouCompanyStackClient } from "@/app/you/components/you-submenu-stack.client";
import { getSession } from "@/lib/auth/auth.server";
import { viewerIsOrganizationOwnerOrAdmin } from "@/lib/helpers/organization-member";

export async function YouCompanyContent() {
  const session = await getSession();
  if (!session) {
    return null;
  }

  const activeOrganizationId = session.session.activeOrganizationId ?? null;
  // A personal workspace has no Company (docs/adr/0088-company-tab.md).
  if (activeOrganizationId === null) {
    redirect("/you");
  }
  const { members } = await getPrivateCachedChatListChrome({
    userId: session.user.id,
    activeOrganizationId,
  });

  return (
    <YouCompanyStackClient
      companyManage={viewerIsOrganizationOwnerOrAdmin(
        activeOrganizationId,
        members,
      )}
    />
  );
}
