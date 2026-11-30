"use client";
import type { Company } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { COMPANY_TABS, type CompanyTab, tabsFor } from "../company-view";
import { useCompany } from "../use-company";
import { FundraisingPanel } from "./fundraising-panel";
import { HolidaysPanel } from "./holidays-panel";
import { ProfilePanel } from "./profile-panel";
import { TeamPanel } from "./team-panel";

/** The Company tab's sections; the open one lives in the URL so links can name it. */
export function CompanyTabs({ initialData }: { initialData: Company }) {
  const t = useTranslations("App.Company");
  const { data } = useCompany(initialData);
  const company = data ?? initialData;
  const tabs = tabsFor(company.access);
  const [requested, setTab] = useQueryState(
    "tab",
    parseAsStringLiteral(COMPANY_TABS).withDefault(tabs[0] ?? "team"),
  );
  const tab: CompanyTab = tabs.includes(requested)
    ? requested
    : (tabs[0] ?? "team");

  return (
    <Tabs
      value={tab}
      onValueChange={(value) => {
        const next = COMPANY_TABS.find((candidate) => candidate === value);
        if (next) void setTab(next);
      }}
      className="min-w-0 gap-4 p-4"
    >
      <TabsList>
        {tabs.map((name) => (
          <TabsTrigger key={name} value={name}>
            {t(`tabs.${name}`)}
          </TabsTrigger>
        ))}
      </TabsList>
      {company.access.manage ? (
        <TabsContent value="profile">
          <ProfilePanel company={company} />
        </TabsContent>
      ) : null}
      <TabsContent value="team">
        <TeamPanel company={company} />
      </TabsContent>
      <TabsContent value="holidays">
        <HolidaysPanel company={company} />
      </TabsContent>
      {company.access.manage ? (
        <TabsContent value="fundraising">
          <FundraisingPanel company={company} />
        </TabsContent>
      ) : null}
    </Tabs>
  );
}
