import { getTranslations } from "next-intl/server";
import { WorkspacePageShell } from "@/app/components/workspace-page-shell";
import {
  ListTableSkeleton,
  PageHeaderSkeleton,
} from "@/components/list-page-skeleton";

export default async function CompanyLoading() {
  const t = await getTranslations("App.Company");
  return (
    <WorkspacePageShell title={t("title")}>
      <div aria-busy="true" aria-live="polite" role="status">
        <span className="sr-only">{t("loading")}</span>
        <PageHeaderSkeleton action />
        <ListTableSkeleton rows={4} />
      </div>
    </WorkspacePageShell>
  );
}
