import { getTranslations } from "next-intl/server";

import { WorkspacePageShell } from "@/app/components/workspace-page-shell";
import {
  ListTableSkeleton,
  PageHeaderSkeleton,
} from "@/components/list-page-skeleton";

export default async function NewsletterLoading() {
  const t = await getTranslations("App.Newsletter");

  return (
    <WorkspacePageShell>
      <PageHeaderSkeleton title={t("title")} tabs search action />
      <div aria-busy="true">
        <ListTableSkeleton rows={6} />
      </div>
    </WorkspacePageShell>
  );
}
