import { getTranslations } from "next-intl/server";

import {
  ListTableSkeleton,
  PageHeaderSkeleton,
} from "@/components/list-page-skeleton";

export default async function MailboxesLoading() {
  const t = await getTranslations();

  return (
    <div aria-busy="true" aria-live="polite" role="status" className="w-full">
      <span className="sr-only">{t("Components.Ui.loading")}</span>
      <PageHeaderSkeleton title={t("App.Mailboxes.title")} />
      <ListTableSkeleton rows={3} />
    </div>
  );
}
