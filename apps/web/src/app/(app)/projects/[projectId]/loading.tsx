import { getTranslations } from "next-intl/server";

import {
  ListTableSkeleton,
  PageHeaderSkeleton,
} from "@/components/list-page-skeleton";
import { Skeleton } from "@/components/ui/skeleton";

export default async function ProjectDetailLoading() {
  const t = await getTranslations("Components.Ui");

  return (
    <div
      aria-busy="true"
      aria-live="polite"
      role="status"
      className="flex w-full flex-col"
    >
      <span className="sr-only">{t("loading")}</span>
      <PageHeaderSkeleton tabs />
      <div aria-hidden className="space-y-8">
        <Skeleton className="h-4 w-64 max-w-full" />
        <div className="space-y-2">
          <Skeleton className="h-4 w-full max-w-prose" />
          <Skeleton className="h-4 w-2/3 max-w-prose" />
        </div>
        <ListTableSkeleton rows={5} />
      </div>
    </div>
  );
}
