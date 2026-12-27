import { Building2, ShieldCheck } from "lucide-react";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { WorkspacePageShell } from "@/app/components/workspace-page-shell";
import { PageEmpty } from "@/components/common/page-empty";
import { PageHeader } from "@/components/page-header";

/**
 * One Company page: the header every list page has, then its panels.
 */
export function CompanyPage({
  title,
  actions,
  search,
  children,
}: {
  title: string;
  actions?: ReactNode;
  search?: ReactNode;
  children: ReactNode;
}) {
  return (
    <WorkspacePageShell>
      <PageHeader title={title} actions={actions} search={search} />
      <div className="flex min-w-0 flex-col gap-3">{children}</div>
    </WorkspacePageShell>
  );
}

/** What a personal workspace sees on every Company page. */
export async function PersonalWorkspaceNotice({ title }: { title: string }) {
  const t = await getTranslations("App.Company");
  return (
    <CompanyPage title={title}>
      <PageEmpty
        kind="first"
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
      <PageEmpty
        kind="first"
        icon={ShieldCheck}
        title={t("ownerOnlyTitle")}
        description={t("ownerOnly")}
      />
    </CompanyPage>
  );
}
