import { getTranslations } from "next-intl/server";
import { HOLDER_CLASS } from "@/components/ui/holder-surface";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** Route fallback for `/organization` and `/organizations/[slug]`: the settings page's header and cards. */
export async function OrganizationSettingsLoading() {
  const t = await getTranslations("App.Organizations.OrganizationDetail");
  return (
    <div className="min-h-full w-full">
      <div
        aria-busy="true"
        aria-live="polite"
        role="status"
        className={cn(HOLDER_CLASS, "space-y-6 p-3")}
      >
        <span className="sr-only">{t("loading")}</span>
        <div aria-hidden className="flex items-center gap-3 px-1">
          <Skeleton className="size-10 rounded-xl" />
          <div className="space-y-2">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-4 w-24" />
          </div>
        </div>
        <Skeleton aria-hidden className="h-44 w-full rounded-xl" />
        <Skeleton aria-hidden className="h-72 w-full rounded-xl" />
        <Skeleton aria-hidden className="h-36 w-full rounded-xl" />
      </div>
    </div>
  );
}
