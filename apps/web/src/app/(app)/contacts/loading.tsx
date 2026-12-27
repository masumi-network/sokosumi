import { getTranslations } from "next-intl/server";
import {
  ListTableSkeleton,
  PageHeaderSkeleton,
} from "@/components/list-page-skeleton";

export default async function ContactsLoading() {
  const t = await getTranslations("Components.Ui");

  return (
    <div
      aria-busy="true"
      aria-live="polite"
      role="status"
      className="flex w-full flex-col"
    >
      <span className="sr-only">{t("loading")}</span>
      <PageHeaderSkeleton tabs search action />
      <ListTableSkeleton />
    </div>
  );
}
