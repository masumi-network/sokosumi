import { getLocale, getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { EmptyState } from "@/components/common/empty-state";
import { settleAdsLoad } from "@/lib/ads/ads-load-error";
import { marketOptions, marketSummary } from "@/lib/ads/market";
import { adsService } from "@/lib/services/ads.service";
import { AdsErrorState } from "./ads-error-state";
import { AdsMarketProfile } from "./ads-market-profile";
import { AdsMarketRefresh, AdsMarketUpdating } from "./ads-market-refresh";
import { AdsMarketResults } from "./ads-market-results";
import { AdsRowsSkeleton } from "./ads-skeleton";

interface AdsMarketSectionProps {
  projectId: string;
  /** A CMO Project: its profile shows as its summary, with no form. */
  readOnly?: boolean;
}

/**
 * The Market tab: the project's profile and, once it has one, its trending
 * keywords and ads. The names of countries and languages, and the summary line,
 * are made here in the reader's language. Without a profile the form is all
 * there is, so nothing is requested from the data provider.
 */
export async function AdsMarketSection({
  projectId,
  readOnly = false,
}: AdsMarketSectionProps) {
  const t = await getTranslations("App.Ads.market");
  const locale = await getLocale();
  const loaded = await settleAdsLoad(adsService.getMarketProfile(projectId));

  if (loaded.isErr()) {
    return (
      <AdsErrorState
        failedTitle={t("errors.failed.profile")}
        kind={loaded.error}
        unavailableTitle={t("errors.unavailable")}
      />
    );
  }

  const { profile } = loaded.value;
  return (
    <AdsMarketRefresh shownUpdatedAt={profile?.updatedAt ?? null}>
      <div className="flex flex-col gap-10">
        {readOnly ? (
          profile ? (
            <p className="text-muted-foreground text-sm">
              {marketSummary(profile, locale)}
            </p>
          ) : (
            <EmptyState
              // The empty tab sits on a panel like the rest of the page (DESIGN.md, Page surfaces).
              className="bg-card-background rounded-xl p-8"
              description={t("readOnlyEmptyBody")}
              title={t("readOnlyEmptyTitle")}
            />
          )
        ) : (
          <AdsMarketProfile
            {...marketOptions(locale)}
            profile={profile}
            projectId={projectId}
            summary={profile ? marketSummary(profile, locale) : null}
          />
        )}
        {profile ? (
          <AdsMarketUpdating>
            <Suspense fallback={<AdsRowsSkeleton />}>
              <AdsMarketResults projectId={projectId} />
            </Suspense>
          </AdsMarketUpdating>
        ) : null}
      </div>
    </AdsMarketRefresh>
  );
}
