import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import OrganizationInformation from "@/app/organizations/[organizationSlug]/components/organization-information";
import { userService } from "@/lib/services/user.service";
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
  const [{ session, company }, t, memberships] = await Promise.all([
    loadCompanyPage(),
    getTranslations("App.Company"),
    userService.getMyMembersWithOrganizations(),
  ]);
  const membership = memberships.find(
    (candidate) =>
      candidate.organizationId === session.session.activeOrganizationId,
  );
  if (!company || !membership)
    return <PersonalWorkspaceNotice title={t("profile.title")} />;
  if (!company.access.manage)
    return <OwnerOnlyNotice title={t("profile.title")} />;
  return (
    <CompanyPage title={t("profile.title")}>
      <ProfilePanel
        company={company}
        organization={
          <OrganizationInformation
            organization={membership.organization}
            member={membership}
          />
        }
      />
    </CompanyPage>
  );
}
