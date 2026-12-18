import { getTranslations } from "next-intl/server";

import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export default async function TikTokStudioLoading() {
  const t = await getTranslations("Components.Ui");

  return (
    <div
      aria-busy="true"
      aria-live="polite"
      role="status"
      className="flex w-full flex-col gap-4"
    >
      <span className="sr-only">{t("loading")}</span>
      <Skeleton aria-hidden className="h-10 w-full" />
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
