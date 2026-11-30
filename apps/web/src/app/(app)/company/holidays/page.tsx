import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { PersonalWorkspaceNotice } from "../components/company-page";
import { HolidaysPanel } from "../components/holidays-panel";
import { loadCompanyPage } from "../load-company";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Company");
  return { title: `${t("tabs.holidays")} · ${t("title")}` };
}

export default async function CompanyHolidaysPage() {
  const [{ company }, t] = await Promise.all([
    loadCompanyPage(),
    getTranslations("App.Company"),
  ]);
  if (!company) return <PersonalWorkspaceNotice title={t("tabs.holidays")} />;
  return <HolidaysPanel company={company} />;
}
