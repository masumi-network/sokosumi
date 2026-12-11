import { getTranslations } from "next-intl/server";

import { ORGANIZATION_LOADING_STATUS_ID } from "@/app/organizations/[organizationSlug]/components/organization-loading-status";
import { LoadingStatus } from "@/components/loading-status";
import { Skeleton } from "@/components/ui/skeleton";

/** The DESIGN.md editor in outline: title, text and preview, Cancel and Save. */
export default async function OrganizationDesignMdEditLoading() {
  const t = await getTranslations("App.DesignMd");
  return (
    // Height as in `FullPageMarkdownEditor`.
    <div className="flex h-[calc(100dvh-6rem-env(safe-area-inset-top))] min-h-[26rem] flex-col">
      <header className="border-b px-4 py-4 sm:px-6">
        <h1 className="font-semibold text-lg tracking-tight sm:text-xl">
          {t("editPageTitle")}
        </h1>
      </header>
      <LoadingStatus
        regionId={ORGANIZATION_LOADING_STATUS_ID}
        text={t("editLoading")}
      />
      <div className="flex min-h-0 flex-1 flex-col">
        <div
          aria-hidden
          className="grid min-h-0 flex-1 gap-4 p-4 sm:p-6 lg:grid-cols-2"
        >
          <Skeleton className="size-full min-h-40 rounded-lg" />
          <Skeleton className="hidden size-full rounded-lg lg:block" />
        </div>
        <div aria-hidden className="border-t px-4 py-4 sm:px-6">
          <div className="flex justify-end gap-2">
            <Skeleton className="h-9 w-20" />
            <Skeleton className="h-9 w-16" />
          </div>
        </div>
      </div>
    </div>
  );
}
