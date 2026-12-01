"use client";

import { CalendarOff } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";

import { DUE_DAY_FORMAT, dueDayDate } from "@/app/tasks/utils/task-due";
import type { AwayStretch } from "@/lib/types/coworker";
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
  const day = (value: string) =>
    format.dateTime(dueDayDate(value), DUE_DAY_FORMAT);
  // Not `dateTimeRange`: Node's ICU puts thin spaces around the dash and
  // browsers do not, so the server text would not hydrate.
  const range =
    away.from === away.to
      ? day(away.to)
      : `${day(away.from)} – ${day(away.to)}`;
  const text = overDue
    ? t("overDue", { range })
    : t("until", { date: day(away.to) });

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
