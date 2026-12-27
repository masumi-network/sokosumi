import { getTranslations } from "next-intl/server";

import { PageHeaderSkeleton } from "@/components/list-page-skeleton";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** The thread list while it loads: its header, then rows of two lines. */
export default async function MailboxListLoading() {
  const t = await getTranslations("Components.Ui");

  return (
    <div aria-busy="true" aria-live="polite" role="status" className="w-full">
      <span className="sr-only">{t("loading")}</span>
      <PageHeaderSkeleton action search tabs />
      <div aria-hidden className={cn(HOLDER_CLASS, "flex flex-col gap-1")}>
        {Array.from({ length: 6 }, (_, index) => (
          <div
            key={index}
            className={cn(
              HOLDER_ITEM_CLASS,
              "flex flex-col gap-3 rounded-lg py-3.5 ps-8 pe-3",
            )}
          >
            <Skeleton className="h-3 w-40 max-w-full" />
            <Skeleton className="h-3 w-56 max-w-full" />
          </div>
        ))}
      </div>
    </div>
  );
}
