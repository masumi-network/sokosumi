import { CalendarSync } from "lucide-react";
import { useTranslations } from "next-intl";

import { TASK_SCHEDULES_PATH } from "@/app/tasks/utils/task-schedule-view";
import { BackLink } from "@/components/back-link";
import { EmptyState } from "@/components/common/empty-state";
import { Button } from "@/components/ui/button";
import { HOLDER_CLASS } from "@/components/ui/holder-surface";

// A deleted schedule, or a link from another workspace, lands here: Core answers 404.
// Synchronous on purpose, like the root not-found (PPR resume, SOK-1080).
export default function TaskScheduleNotFound() {
  const t = useTranslations("App.Tasks.Schedules.NotFound");

  return (
    <div className="content-in flex w-full flex-col pb-6">
      <div className={HOLDER_CLASS}>
        <EmptyState
          icon={CalendarSync}
          title={t("title")}
          description={t("description")}
          action={
            <Button asChild>
              <BackLink href={TASK_SCHEDULES_PATH}>{t("back")}</BackLink>
            </Button>
          }
        />
      </div>
    </div>
  );
}
