import { Building2 } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import { WorkspacePageShell } from "@/app/components/workspace-page-shell";
import { EmptyState } from "@/components/common/empty-state";
import { getSession } from "@/lib/auth/auth.server";
import { readCompany } from "@/lib/services/company.server";
import { CompanyTabs } from "./components/company-tabs";

// Workspace-scoped and authenticated: the records are the organization's.
export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Company");
  return { title: t("title"), description: t("description") };
}

/**
 * The organization's own records: profile, team, holidays and the round.
 * A personal workspace has none, so it says where they live instead.
 */
export default async function CompanyPage() {
  await connection();
  const session = await getSession();
  if (!session) return notFound();
  const [company, t] = await Promise.all([
    readCompany(),
    getTranslations("App.Company"),
  ]);
  return (
    <WorkspacePageShell title={t("title")}>
      {company ? (
        <CompanyTabs initialData={company} />
      ) : (
        <EmptyState
          icon={Building2}
          title={t("personalWorkspaceTitle")}
          description={t("personalWorkspace")}
        />
      )}
    </WorkspacePageShell>
  );
}
