"use client";

import type { ProjectAdAccount } from "@sokosumi/core-client";
import { META_ADS_OFFERED } from "@sokosumi/utils";
import { Megaphone } from "lucide-react";
import { useTranslations } from "next-intl";
import { useQueryState } from "nuqs";

import { ADS_TABS, adsSearchParams } from "@/app/ads/ads-query";
import { PageEmpty } from "@/components/common/page-empty";
import { PageHeader } from "@/components/page-header";
import { SearchablePageContent } from "@/components/searchable-page-content";
import { Button } from "@/components/ui/button";
import {
  SEGMENTED_TAB_TRIGGER_CLASS_NAME,
  SEGMENTED_TABS_LIST_CLASS_NAME,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs";

import { AdsAccounts } from "./ads-accounts";
import { AdsCampaignRowsSkeleton, AdsRowsSkeleton } from "./ads-skeleton";

interface AdsTabsProps {
  accounts: ProjectAdAccount[];
  /**
   * The server-rendered Campaigns tab. The page only renders it while the URL
   * is on Campaigns, so it is absent for a moment after switching back.
   */
  campaigns: React.ReactNode;
  /** The server-rendered Market tab, present only while the URL is on it. */
  market: React.ReactNode;
  /** Campaigns' filters: the account and the days. */
  toolbar: React.ReactNode;
  newCampaign: React.ReactNode;
  projectId: string;
  /** A CMO Project: CMO runs its ads, so they are only read (ADR 0066). */
  readOnly?: boolean;
}

/**
 * Ads' three tabs, driven by `?tab=`. Campaigns is the default and keeps the
 * URL clean. Switching tabs asks the server for the page again so it only
 * loads what is shown.
 */
export function AdsTabs({
  accounts,
  campaigns,
  market,
  projectId,
  toolbar,
  newCampaign,
  readOnly = false,
}: AdsTabsProps) {
  const t = useTranslations("App.Ads");
  const [tab, setTab] = useQueryState(
    "tab",
    adsSearchParams.tab.withOptions({ shallow: false }),
  );

  return (
    <Tabs
      className="gap-0"
      value={tab}
      onValueChange={(value) => {
        const next = ADS_TABS.find((candidate) => candidate === value);
        if (next) void setTab(next);
      }}
    >
      <SearchablePageContent
        key={projectId}
        renderHeader={(search) => (
          <PageHeader
            title={t("title")}
            tabs={
              <TabsList
                aria-label={t("tabsLabel")}
                className={SEGMENTED_TABS_LIST_CLASS_NAME}
              >
                {ADS_TABS.map((candidate) => (
                  <TabsTrigger
                    key={candidate}
                    className={SEGMENTED_TAB_TRIGGER_CLASS_NAME}
                    value={candidate}
                  >
                    {t(`tabs.${candidate}`)}
                  </TabsTrigger>
                ))}
              </TabsList>
            }
            actions={tab === "campaigns" ? newCampaign : null}
            // Campaigns and Accounts have nothing to find before an account.
            search={tab === "market" || accounts.length > 0 ? search : null}
            filters={tab === "campaigns" ? toolbar : null}
          />
        )}
      >
        <TabsContent value="campaigns">
          {accounts.length === 0 ? (
            <PageEmpty
              kind="first"
              icon={Megaphone}
              action={
                readOnly ? undefined : (
                  <Button onClick={() => void setTab("accounts")} type="button">
                    {t("campaigns.emptyAction")}
                  </Button>
                )
              }
              description={t(
                META_ADS_OFFERED
                  ? "campaigns.emptyBody"
                  : "campaigns.emptyBodyGoogle",
              )}
              title={t("campaigns.emptyTitle")}
            />
          ) : (
            (campaigns ?? <AdsCampaignRowsSkeleton />)
          )}
        </TabsContent>
        <TabsContent value="market">
          {market ?? <AdsRowsSkeleton />}
        </TabsContent>
        <TabsContent value="accounts">
          <AdsAccounts
            accounts={accounts}
            projectId={projectId}
            readOnly={readOnly}
          />
        </TabsContent>
      </SearchablePageContent>
    </Tabs>
  );
}
