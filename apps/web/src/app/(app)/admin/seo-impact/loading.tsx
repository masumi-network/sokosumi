import { getTranslations } from "next-intl/server";
import { Skeleton } from "@/components/ui/skeleton";

export default async function AdminSeoImpactLoading() {
  const t = await getTranslations("App.Admin.SeoImpact");

  return (
    <div
      aria-busy="true"
      aria-live="polite"
      role="status"
      className="min-h-full w-full space-y-6 py-2"
    >
      <span className="sr-only">{t("title")}</span>
      <div aria-hidden className="space-y-6">
        <div className="space-y-2">
          <Skeleton className="h-8 w-40" />
          <Skeleton className="h-4 w-80 max-w-full" />
        </div>
        <div className="space-y-2">
          <Skeleton className="h-8 w-72 max-w-full" />
          <Skeleton className="h-8 w-80 max-w-full" />
          <Skeleton className="h-8 w-96 max-w-full" />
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
