import { getTranslations } from "next-intl/server";

import { PageHeaderSkeleton } from "@/components/list-page-skeleton";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export default async function OmiLoading() {
  const t = await getTranslations("Components.Ui");

  return (
    <div aria-busy="true" aria-live="polite" role="status" className="w-full">
      <span className="sr-only">{t("loading")}</span>
      <PageHeaderSkeleton action />
      <div aria-hidden className={cn(HOLDER_CLASS, "flex flex-col gap-2")}>
        {Array.from({ length: 3 }, (_, index) => (
          <div key={index} className={cn(HOLDER_ITEM_CLASS, "space-y-2 p-4")}>
            <Skeleton className="h-4 w-48 max-w-full" />
            <Skeleton className="h-3 w-3/4" />
          </div>
        ))}
      </div>
    </div>
  );
}
