import { getTranslations } from "next-intl/server";

import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export default async function ProjectDetailLoading() {
  const t = await getTranslations("Components.Ui");

  return (
    <div
      aria-busy="true"
      aria-live="polite"
      role="status"
      className="flex w-full flex-col gap-4"
    >
      <span className="sr-only">{t("loading")}</span>
      <div aria-hidden className="flex items-center justify-between gap-3">
        <Skeleton className="h-8 w-56 max-w-full" />
        <Skeleton className="h-8 w-24" />
      </div>
      <div aria-hidden className={cn(HOLDER_CLASS, "flex flex-col gap-2")}>
        {Array.from({ length: 3 }, (_, index) => (
          <div key={index} className={cn(HOLDER_ITEM_CLASS, "space-y-2 p-4")}>
            <Skeleton className="h-5 w-48 max-w-full" />
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        ))}
      </div>
    </div>
  );
}
