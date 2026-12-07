import { getTranslations } from "next-intl/server";

import { HOLDER_CLASS } from "@/components/ui/holder-surface";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/**
 * The studio's shape while a click opens it before its content is loaded: the
 * form's steps in the first column and the 9:16 stage beside them, so the
 * page under the sidebar changes at once instead of after the load.
 */
export default async function TikTokStudioLoading() {
  const t = await getTranslations("App.TikTokStudio");

  return (
    // A named, indeterminate progress indicator: a live region mounted with its
    // text and busy would unmount before its announcement.
    <div
      aria-label={t("loading")}
      className="w-full min-w-0"
      role="progressbar"
    >
      <div
        aria-hidden
        className="grid min-w-0 items-start gap-2 lg:grid-cols-[minmax(0,1fr)_22rem]"
      >
        <div className="flex min-w-0 flex-col gap-2">
          <div className={cn(HOLDER_CLASS, "flex flex-col gap-3 p-4")}>
            <Skeleton className="h-5 w-40" />
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <Skeleton className="aspect-9/16 w-full rounded-lg" />
              <Skeleton className="aspect-9/16 w-full rounded-lg" />
              <Skeleton className="aspect-9/16 w-full rounded-lg max-sm:hidden" />
            </div>
          </div>
          <div className={cn(HOLDER_CLASS, "flex flex-col gap-3 p-4")}>
            <Skeleton className="h-5 w-32" />
            <Skeleton className="h-24 w-full" />
          </div>
        </div>
        <div
          className={cn(
            HOLDER_CLASS,
            "mx-auto w-full max-w-72 p-2 max-lg:hidden lg:max-w-none",
          )}
        >
          <Skeleton className="aspect-9/16 w-full rounded-lg" />
        </div>
      </div>
    </div>
  );
}
