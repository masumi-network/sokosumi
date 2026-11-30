import { getTranslations } from "next-intl/server";
import { WorkspacePageShell } from "@/app/components/workspace-page-shell";
import { Skeleton } from "@/components/ui/skeleton";

export default async function CompanyLoading() {
  const t = await getTranslations("App.Company");
  return (
    <WorkspacePageShell title={t("title")}>
      <div aria-busy="true" aria-live="polite" role="status" className="p-4">
        <span className="sr-only">{t("loading")}</span>
        <Skeleton aria-hidden className="mb-4 h-9 w-80" />
        <Skeleton aria-hidden className="h-80 w-full" />
      </div>
    </WorkspacePageShell>
  );
}
