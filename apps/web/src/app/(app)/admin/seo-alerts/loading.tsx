import { getTranslations } from "next-intl/server";
import { Skeleton } from "@/components/ui/skeleton";

export default async function AdminSeoAlertsLoading() {
  const t = await getTranslations("App.Admin.SeoAlerts");

  return (
    <div
      aria-busy="true"
      aria-live="polite"
      role="status"
      className="w-full space-y-6 py-2"
    >
      <span className="sr-only">{t("title")}</span>
      <div aria-hidden className="space-y-6">
        <Skeleton className="h-8 w-44" />
        <div className="flex flex-wrap items-center justify-between gap-4 border-b pb-2">
          <div className="flex gap-5">
            <Skeleton className="h-6 w-24" />
            <Skeleton className="h-6 w-24" />
            <Skeleton className="h-6 w-20" />
            <Skeleton className="h-6 w-20" />
          </div>
          <Skeleton className="h-9 w-48" />
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[0, 1, 2, 3].map((tile) => (
            <Skeleton key={tile} className="h-18 rounded-lg" />
          ))}
        </div>
        <div className="space-y-2">
          {[0, 1, 2, 3, 4].map((row) => (
            <Skeleton key={row} className="h-12 w-full" />
          ))}
        </div>
      </div>
    </div>
  );
}
