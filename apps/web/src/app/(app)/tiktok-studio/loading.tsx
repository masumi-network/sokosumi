import { getTranslations } from "next-intl/server";

import { PageHeaderSkeleton } from "@/components/list-page-skeleton";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export default async function TikTokStudioLoading() {
  const [t, page] = await Promise.all([
    getTranslations("Components.Ui"),
    getTranslations("App.TikTokStudio"),
  ]);

  return (
    <div
      aria-busy="true"
      aria-live="polite"
      role="status"
      className="flex w-full flex-col"
    >
      <span className="sr-only">{t("loading")}</span>
      <PageHeaderSkeleton title={page("title")} />
      <div
        aria-hidden
        className={cn(
          HOLDER_CLASS,
          "grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3",
        )}
      >
        {Array.from({ length: 3 }, (_, index) => (
          <div key={index} className={cn(HOLDER_ITEM_CLASS, "p-3")}>
            <Skeleton className="aspect-video w-full" />
          </div>
        ))}
      </div>
    </div>
  );
}
