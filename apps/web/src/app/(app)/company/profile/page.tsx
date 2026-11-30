import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import {
  CompanyPage,
  OwnerOnlyNotice,
  PersonalWorkspaceNotice,
} from "../components/company-page";
import { ProfilePanel } from "../components/profile-panel";
import { loadCompanyPage } from "../load-company";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Company");
  return { title: `${t("tabs.profile")} · ${t("title")}` };
}

export default async function CompanyProfilePage() {
  const [{ company }, t] = await Promise.all([
    loadCompanyPage(),
    getTranslations("App.Company"),
  ]);
  if (!company) return <PersonalWorkspaceNotice title={t("tabs.profile")} />;
  if (!company.access.manage)
    return <OwnerOnlyNotice title={t("tabs.profile")} />;
  return (
    <CompanyPage title={t("tabs.profile")} description={t("profile.intro")}>
      <ProfilePanel company={company} />
    </CompanyPage>
  );
}
