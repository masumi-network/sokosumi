import { getTranslations } from "next-intl/server";
import { WorkspacePageShell } from "@/app/components/workspace-page-shell";
import { HOLDER_CLASS } from "@/components/ui/holder-surface";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export default async function CompanyLoading() {
  const t = await getTranslations("App.Company");
  return (
    <WorkspacePageShell title={t("title")}>
      <div
        aria-busy="true"
        aria-live="polite"
        role="status"
        className="flex flex-col gap-4 p-4"
      >
        <span className="sr-only">{t("loading")}</span>
        <Skeleton aria-hidden className="h-7 w-48" />
        <div className={cn(HOLDER_CLASS, "flex flex-col gap-2")}>
          <Skeleton aria-hidden className="h-14 w-full" />
          <Skeleton aria-hidden className="h-14 w-full" />
          <Skeleton aria-hidden className="h-14 w-full" />
        </div>
      </div>
    </WorkspacePageShell>
  );
}
