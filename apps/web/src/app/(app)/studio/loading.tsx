import { getTranslations } from "next-intl/server";

import { PageHeaderSkeleton } from "@/components/list-page-skeleton";
import { Skeleton } from "@/components/ui/skeleton";

export default async function StudioLoading() {
  const [t, tStudio] = await Promise.all([
    getTranslations("Components.Ui"),
    getTranslations("App.Studio"),
  ]);

  return (
    <div
      aria-busy="true"
      aria-live="polite"
      role="status"
      className="flex w-full flex-1 flex-col"
    >
      <span className="sr-only">{t("loading")}</span>
      <PageHeaderSkeleton title={tStudio("title")} />
      <Skeleton
        aria-hidden
        className="-mb-4 min-h-96 flex-1 rounded-t-xl rounded-b-none"
      />
    </div>
  );
}
