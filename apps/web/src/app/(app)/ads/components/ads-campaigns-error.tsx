"use client";

import type { ProjectAdProvider } from "@sokosumi/core-client";
import Link from "next/link";
import { useTranslations } from "next-intl";

import { PageEmpty } from "@/components/common/page-empty";
import { Button } from "@/components/ui/button";
import type { CampaignsLoadError } from "@/lib/ads/ads-load-error";
import { AdsErrorState } from "./ads-error-state";

interface AdsCampaignsErrorProps {
  kind: CampaignsLoadError;
  projectId: string;
  provider: ProjectAdProvider;
}

/** The Campaigns tab's own error, so the rest of the page stays usable. */
export function AdsCampaignsError({
  kind,
  projectId,
  provider,
}: AdsCampaignsErrorProps) {
  const t = useTranslations("App.Ads.campaigns.errors");
  const tProvider = useTranslations("App.Ads.accounts.providers");

  if (kind === "not_active") {
    const params = new URLSearchParams({ projectId, tab: "accounts" });
    return (
      <PageEmpty
        kind="error"
        action={
          <Button asChild>
            <Link href={`/ads?${params.toString()}`}>
              {t("notActive.action")}
            </Link>
          </Button>
        }
        description={t("notActive.description")}
        title={t("notActive.title")}
      />
    );
  }

  return (
    <AdsErrorState
      failedTitle={t("failed.title")}
      kind={kind}
      unavailableTitle={t("unavailable.title", {
        provider: tProvider(provider),
      })}
    />
  );
}
