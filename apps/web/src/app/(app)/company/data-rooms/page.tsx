import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { PersonalWorkspaceNotice } from "../components/company-page";
import { loadCompanyPage } from "../load-company";
import { DataRoomsList } from "./data-rooms-list";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Company");
  return { title: `${t("dataRooms.title")} · ${t("title")}` };
}

/** The workspace's data rooms: the folders investors are let into. */
export default async function CompanyDataRoomsPage() {
  const [{ session, company }, t] = await Promise.all([
    loadCompanyPage(),
    getTranslations("App.Company"),
  ]);
  const organizationId = session.session.activeOrganizationId ?? null;
  if (!company || !organizationId)
    return <PersonalWorkspaceNotice title={t("dataRooms.title")} />;
  return <DataRoomsList organizationId={organizationId} />;
}
