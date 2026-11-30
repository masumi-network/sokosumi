import { Building2, ShieldCheck } from "lucide-react";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { WorkspacePageShell } from "@/app/components/workspace-page-shell";
import { EmptyState } from "@/components/common/empty-state";

/**
 * One Company page: a heading row with the page's actions, then its panels.
 * The sidebar names the section, so the `h1` stays with the shell.
 */
export function CompanyPage({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <WorkspacePageShell title={title}>
      <div className="flex min-w-0 flex-col gap-4 p-4">
        <header className="flex min-w-0 flex-wrap items-end gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
            {description ? (
              <p className="text-muted-foreground text-sm">{description}</p>
            ) : null}
          </div>
          {actions}
        </header>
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
