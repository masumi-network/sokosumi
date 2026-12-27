import { getTranslations } from "next-intl/server";

import { PageHeaderSkeleton } from "@/components/list-page-skeleton";
import { Skeleton } from "@/components/ui/skeleton";

export default async function CalendarLoading() {
  const t = await getTranslations("Components.Ui");

  return (
    <div
      aria-busy="true"
      aria-live="polite"
      role="status"
      className="flex min-h-[560px] flex-1 flex-col"
    >
      <span className="sr-only">{t("loadingCalendar")}</span>
      <PageHeaderSkeleton tabs search action />
      <Skeleton aria-hidden className="min-h-0 w-full flex-1 rounded-xl" />
    </div>
  );
}
