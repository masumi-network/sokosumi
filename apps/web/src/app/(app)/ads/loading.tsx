import { getTranslations } from "next-intl/server";

import { WorkspacePageShell } from "@/app/components/workspace-page-shell";
import { PageHeaderSkeleton } from "@/components/list-page-skeleton";

import { AdsCampaignRowsBones } from "./components/ads-skeleton";

export default async function AdsLoading() {
  const t = await getTranslations("App.Ads");

  return (
    <WorkspacePageShell>
      <PageHeaderSkeleton title={t("title")} tabs search />
      <div aria-busy="true" aria-live="polite" role="status">
        <span className="sr-only">{t("loading")}</span>
        <div aria-hidden>
          <AdsCampaignRowsBones />
        </div>
      </div>
    </WorkspacePageShell>
  );
}
