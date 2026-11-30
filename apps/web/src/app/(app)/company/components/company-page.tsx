import { Building2, ShieldCheck } from "lucide-react";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { WorkspacePageShell } from "@/app/components/workspace-page-shell";
import { EmptyState } from "@/components/common/empty-state";

/**
 * One Company page: its panels, content first, like Tasks and Contacts. The
 * sidebar names the page, so the `h1` is the shell's and read only by screen
 * readers. Actions sit in a toolbar row above the panels.
 */
export function CompanyPage({
  title,
  actions,
  children,
}: {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <WorkspacePageShell title={title}>
      <div className="flex min-w-0 flex-col gap-3 p-4">
        {actions ? (
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
            {actions}
          </div>
        ) : null}
        {children}
      </div>
    </WorkspacePageShell>
  );
}

/** What a personal workspace sees on every Company page. */
export async function PersonalWorkspaceNotice({ title }: { title: string }) {
  const t = await getTranslations("App.Company");
  return (
    <CompanyPage title={title}>
      <EmptyState
        icon={Building2}
        title={t("personalWorkspaceTitle")}
        description={t("personalWorkspace")}
      />
    </CompanyPage>
  );
}

/** What a member sees on a page that is the owner's and admins'. */
export async function OwnerOnlyNotice({ title }: { title: string }) {
  const t = await getTranslations("App.Company");
  return (
    <CompanyPage title={title}>
      <EmptyState
        icon={ShieldCheck}
        title={t("ownerOnlyTitle")}
        description={t("ownerOnly")}
      />
    </CompanyPage>
  );
}
