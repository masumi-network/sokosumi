import { getTranslations } from "next-intl/server";
import { WorkspacePageShell } from "@/app/components/workspace-page-shell";
import { HOLDER_CLASS } from "@/components/ui/holder-surface";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

// Shaped like what opens most: the audit list's toolbar over a few audit rows. Metric
// cards drew four screens of grey on a phone before a one-row list or the first-audit form.
export default async function SeoLoading() {
  const t = await getTranslations("App.Seo");
  return (
    <WorkspacePageShell title={t("title")}>
      <div
        aria-busy="true"
        aria-live="polite"
        role="status"
        className="flex flex-col gap-6"
      >
        <span className="sr-only">{t("loading")}</span>
        <div aria-hidden className="flex flex-wrap items-center gap-3">
          <Skeleton className="h-7 w-48 max-w-full" />
          <Skeleton className="ml-auto h-9 w-56 max-w-full" />
        </div>
        <div aria-hidden className={cn(HOLDER_CLASS, "flex flex-col gap-2")}>
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      </div>
    </WorkspacePageShell>
  );
}
