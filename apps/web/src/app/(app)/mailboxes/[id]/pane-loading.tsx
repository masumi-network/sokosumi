import { getTranslations } from "next-intl/server";

import {
  ListTableSkeleton,
  PageHeaderSkeleton,
} from "@/components/list-page-skeleton";

/** One pane of a Mailbox while it loads: its thread list, or what is open. */
export default async function MailboxPaneLoading() {
  const t = await getTranslations("Components.Ui");

  return (
    <div aria-busy="true" aria-live="polite" role="status" className="w-full">
      <span className="sr-only">{t("loading")}</span>
      <PageHeaderSkeleton search tabs />
      <ListTableSkeleton rows={6} />
    </div>
  );
}
