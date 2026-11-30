import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import {
  CompanyPage,
  PersonalWorkspaceNotice,
} from "./components/company-page";
import { OverviewCards } from "./components/overview-cards";
import { loadCompanyPage } from "./load-company";

// Workspace-scoped and authenticated: the records are the organization's.
export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Company");
  return { title: t("title"), description: t("description") };
}

/** The section's front page: where the team, the raise and the rooms stand. */
export default async function CompanyOverviewPage() {
  const [{ session, company }, t] = await Promise.all([
    loadCompanyPage(),
    getTranslations("App.Company"),
  ]);
  if (!company) return <PersonalWorkspaceNotice title={t("title")} />;
  return (
    <CompanyPage title={t("overview.title")} description={t("description")}>
      <OverviewCards company={company} viewerUserId={session.user.id} />
    </CompanyPage>
  );
}
