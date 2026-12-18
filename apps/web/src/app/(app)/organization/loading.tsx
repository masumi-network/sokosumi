import { getTranslations } from "next-intl/server";

import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export default async function OrganizationLoading() {
  const t = await getTranslations("Components.Ui");

  return (
    <div
      aria-busy="true"
      aria-live="polite"
      role="status"
      className="flex w-full flex-col gap-4"
    >
      <span className="sr-only">{t("loading")}</span>
      <Skeleton aria-hidden className="h-8 w-52 max-w-full" />
      <div aria-hidden className={cn(HOLDER_CLASS, "flex flex-col gap-2")}>
        {Array.from({ length: 3 }, (_, index) => (
          <div key={index} className={cn(HOLDER_ITEM_CLASS, "space-y-2 p-4")}>
            <Skeleton className="h-4 w-44 max-w-full" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        ))}
      </div>
    </div>
  );
}
