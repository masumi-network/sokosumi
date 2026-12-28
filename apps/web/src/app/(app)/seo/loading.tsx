import { getTranslations } from "next-intl/server";
import { WorkspacePageShell } from "@/app/components/workspace-page-shell";
import {
  ListTableSkeleton,
  PageHeaderSkeleton,
} from "@/components/list-page-skeleton";

export default async function SeoLoading() {
  const t = await getTranslations("App.Seo");
  return (
    <WorkspacePageShell>
      <PageHeaderSkeleton title={t("title")} search action />
      <div role="status" aria-label={t("loading")}>
        <ListTableSkeleton rows={5} />
      </div>
    </WorkspacePageShell>
  );
}
