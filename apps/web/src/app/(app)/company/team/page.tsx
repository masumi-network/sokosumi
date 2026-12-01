import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { PersonalWorkspaceNotice } from "../components/company-page";
import { TeamMembers } from "../components/team-members";
import { TeamPanel } from "../components/team-panel";
import { loadCompanyPage } from "../load-company";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Company");
  return { title: `${t("tabs.team")} · ${t("title")}` };
}

export default async function CompanyTeamPage() {
  const [{ session, company }, t] = await Promise.all([
    loadCompanyPage(),
    getTranslations("App.Company"),
  ]);
  const organizationId = session.session.activeOrganizationId;
  if (!company || !organizationId)
    return <PersonalWorkspaceNotice title={t("tabs.team")} />;
  return (
    <TeamPanel
      company={company}
      viewerUserId={session.user.id}
      members={<TeamMembers organizationId={organizationId} />}
    />
  );
}
