import { getTranslations } from "next-intl/server";

import { Skeleton } from "@/components/ui/skeleton";

export default async function CalendarLoading() {
  const t = await getTranslations("Components.Ui");

  return (
    <div
      aria-busy="true"
      aria-live="polite"
      role="status"
      className="space-y-3"
    >
      <span className="sr-only">{t("loadingCalendar")}</span>
      <Skeleton aria-hidden className="h-8 w-full" />
      <Skeleton aria-hidden className="h-140 w-full" />
    </div>
  );
}
