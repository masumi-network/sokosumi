import { getTranslations } from "next-intl/server";

import { ORGANIZATION_LOADING_STATUS_ID } from "@/app/organizations/[organizationSlug]/components/organization-loading-status";
import { LoadingStatus } from "@/components/loading-status";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { HOLDER_CLASS } from "@/components/ui/holder-surface";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/**
 * Organization settings in outline: the name row and three cards, laid out
 * like `OrganizationSettingsContent`. `/organization` shows the same page.
 */
export default async function OrganizationLoadingPage() {
  const t = await getTranslations("App.Organizations.OrganizationDetail");
  return (
    <div className="min-h-full w-full">
      <LoadingStatus
        regionId={ORGANIZATION_LOADING_STATUS_ID}
        text={t("loading")}
      />
      <div className={cn(HOLDER_CLASS, "space-y-6 p-3")}>
        <div aria-hidden className="flex items-center gap-3 px-1">
          <Skeleton className="size-10 rounded-xl" />
          <div className="flex flex-col gap-2">
            <Skeleton className="h-5 w-44 max-w-full" />
            <Skeleton className="h-4 w-28" />
          </div>
        </div>
        {[0, 1, 2].map((card) => (
          <Card aria-hidden key={card}>
            <CardHeader>
              <Skeleton className="h-5 w-36" />
              <Skeleton className="h-4 w-full max-w-md" />
            </CardHeader>
            <CardContent className="space-y-3">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
