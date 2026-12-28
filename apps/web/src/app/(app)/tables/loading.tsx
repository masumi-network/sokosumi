import { getTranslations } from "next-intl/server";

import {
  ListTableSkeleton,
  PageHeaderSkeleton,
} from "@/components/list-page-skeleton";

export default async function TablesLoading() {
  const t = await getTranslations();

  return (
    <div aria-busy="true" aria-live="polite" role="status">
      <span className="sr-only">{t("Components.Ui.loading")}</span>
      <PageHeaderSkeleton title={t("App.Tables.tables")} action search tabs />
      <ListTableSkeleton />
    </div>
  );
}
