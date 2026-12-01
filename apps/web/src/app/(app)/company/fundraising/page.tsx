import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import {
  OwnerOnlyNotice,
  PersonalWorkspaceNotice,
} from "../components/company-page";
import { FundraisingPanel } from "../components/fundraising-panel";
import { loadCompanyPage } from "../load-company";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Company");
  return { title: `${t("tabs.fundraising")} · ${t("title")}` };
}

export default async function CompanyFundraisingPage() {
  const [{ company }, t] = await Promise.all([
    loadCompanyPage(),
    getTranslations("App.Company"),
  ]);
  if (!company)
    return <PersonalWorkspaceNotice title={t("tabs.fundraising")} />;
  if (!company.access.manage)
    return <OwnerOnlyNotice title={t("tabs.fundraising")} />;
  return <FundraisingPanel company={company} />;
}
