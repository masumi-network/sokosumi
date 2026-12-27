import { getTranslations } from "next-intl/server";

import { WorkspacePageShell } from "@/app/components/workspace-page-shell";
import { PageHeaderSkeleton } from "@/components/list-page-skeleton";
import { Skeleton } from "@/components/ui/skeleton";

export default async function NewsletterAnalyticsLoading() {
  const t = await getTranslations("App.Newsletter");

  return (
    <WorkspacePageShell>
      <PageHeaderSkeleton title={t("title")} tabs />
      <div aria-busy="true" className="space-y-6">
        <Skeleton className="h-10 w-64" />
        <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
          {[0, 1, 2, 3].map((key) => (
            <Skeleton key={key} className="h-24" />
          ))}
        </div>
        <Skeleton className="h-60 w-full" />
      </div>
    </WorkspacePageShell>
  );
}
