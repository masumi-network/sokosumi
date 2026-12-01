"use client";

import { CalendarOff } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";

import type { AwayStretch } from "@/app/tasks/utils/assignee-away";
import { DUE_DAY_FORMAT, dueDayDate } from "@/app/tasks/utils/task-due";
import { cn } from "@/lib/utils";

/**
 * Company leave of a member, where work is handed out. `overDue` says the
 * leave covers the Task's due date; otherwise it covers today.
 */
export function TaskAssigneeAway({
  away,
  overDue = false,
  variant = "inline",
}: {
  away: AwayStretch;
  overDue?: boolean;
  /** `row` matches the Task page's Properties rows. */
  variant?: "inline" | "row";
}) {
  const t = useTranslations("App.Tasks.Away");
  const format = useFormatter();
  const until = format.dateTime(dueDayDate(away.to), DUE_DAY_FORMAT);
  const text = overDue
    ? t("overDue", {
        range: format.dateTimeRange(
          dueDayDate(away.from),
          dueDayDate(away.to),
          DUE_DAY_FORMAT,
        ),
      })
    : t("until", { date: until });

  if (variant === "inline") {
    return (
      <span className="text-muted-foreground shrink-0 text-xs">{text}</span>
    );
  }
  return (
    <p
      className={cn(
        "flex h-8 min-w-0 items-center gap-2 text-sm",
        overDue ? "text-foreground font-medium" : "text-muted-foreground",
      )}
    >
      <span className="flex size-5 shrink-0 items-center justify-center">
        <CalendarOff className="size-4" aria-hidden />
      </span>
      <span className="truncate">{text}</span>
    </p>
  );
}
