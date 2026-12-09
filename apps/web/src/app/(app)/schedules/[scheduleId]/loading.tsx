import { getTranslations } from "next-intl/server";
import {
  TASK_DETAIL_GRID_CLASS,
  TASK_DETAIL_MAIN_CLASS,
  TASK_DETAIL_SHELL_CLASS,
  TASK_DETAIL_SIDEBAR_CLASS,
} from "@/app/tasks/constants";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** Shaped like the schedule page so it does not jump when the page lands. */
export default async function TaskScheduleDetailLoading() {
  const t = await getTranslations("App.Tasks.Schedules.Detail");

  return (
    <div
      className="min-h-full w-full"
      aria-busy="true"
      aria-live="polite"
      role="status"
    >
      <span className="sr-only">{t("loading")}</span>
      <div aria-hidden className={TASK_DETAIL_SHELL_CLASS}>
        <div className={TASK_DETAIL_GRID_CLASS}>
          <div className={TASK_DETAIL_MAIN_CLASS}>
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <Skeleton className="h-5 w-24" />
                <div className="flex items-center gap-1">
                  <Skeleton className="h-8 w-24" />
                  <Skeleton className="size-10 md:size-8" />
                  <Skeleton className="size-10 md:size-8" />
                </div>
              </div>
              <Skeleton className="h-7 w-2/3" />
            </div>

            <section className="space-y-3">
              <Skeleton className="h-3 w-24" />
              <div className={cn(HOLDER_CLASS, "flex flex-col gap-1")}>
                {Array.from({ length: 4 }, (_, index) => (
                  <div
                    key={index}
                    className={cn(HOLDER_ITEM_CLASS, "px-4 py-2.5")}
                  >
                    <Skeleton className="h-5 w-44" />
                  </div>
                ))}
              </div>
            </section>

            <section className="space-y-3">
              <Skeleton className="h-3 w-24" />
              <Skeleton className="h-5 w-64 max-w-full" />
            </section>
          </div>

          <div className={TASK_DETAIL_SIDEBAR_CLASS}>
            <section className="space-y-4">
              <Skeleton className="h-3 w-20" />
              <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-3">
                {Array.from({ length: 6 }, (_, index) => (
                  <div key={index} className="contents">
                    <Skeleton className="h-5 w-16" />
                    <Skeleton className="h-5 w-32 max-w-full" />
                  </div>
                ))}
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
