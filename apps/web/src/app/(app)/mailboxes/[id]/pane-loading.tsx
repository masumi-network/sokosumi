import { getTranslations } from "next-intl/server";

import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** What is open beside the list while it loads: a subject and its cards. */
export default async function MailboxPaneLoading() {
  const t = await getTranslations("Components.Ui");

  return (
    <div
      aria-busy="true"
      aria-live="polite"
      role="status"
      className="flex w-full flex-col gap-4"
    >
      <span className="sr-only">{t("loading")}</span>
      <Skeleton aria-hidden className="h-7 w-2/3" />
      <div aria-hidden className={cn(HOLDER_CLASS, "flex flex-col gap-1")}>
        {Array.from({ length: 2 }, (_, index) => (
          <div
            key={index}
            className={cn(HOLDER_ITEM_CLASS, "flex flex-col gap-3 p-4")}
          >
            <Skeleton className="h-4 w-48 max-w-full" />
            <Skeleton className="h-3 w-full max-w-prose" />
            <Skeleton className="h-3 w-3/4 max-w-prose" />
          </div>
        ))}
      </div>
    </div>
  );
}
