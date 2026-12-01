"use client";

import { CalendarOff } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useTransition } from "react";
import { toast } from "sonner";

import {
  DUE_DAY_FORMAT,
  dueDayDate,
  shiftDay,
} from "@/app/tasks/utils/task-due";
import { Button } from "@/components/ui/button";
import { setTaskDueOn } from "@/lib/actions/task/action";
import type { AwayStretch } from "@/lib/types/coworker";
import { cn } from "@/lib/utils";

/**
 * Company leave of a member, where work is handed out. `overDue` says the
 * leave covers the Task's due date; otherwise it covers today. With `move`,
 * an over-due note offers to move the due date to the day after the leave.
 */
export function TaskAssigneeAway({
  away,
  overDue = false,
  variant = "inline",
  move,
}: {
  away: AwayStretch;
  overDue?: boolean;
  /** `row` matches the Task page's Properties rows. */
  variant?: "inline" | "row";
  /** The Task and its current due date, when the viewer may change it. */
  move?: { taskId: string; dueOn: string };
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
  const note = (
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
  if (!overDue || !move) return note;
  // Its own line, under the text: beside it, the note truncated on a phone.
  return (
    <div>
      {note}
      <div className="ps-7">
        <MoveDueAfterLeave {...move} to={shiftDay(away.to, 1)} day={day} />
      </div>
    </div>
  );
}

/** Sets the due date to `to`; the toast's Undo puts the old one back. */
function MoveDueAfterLeave({
  taskId,
  dueOn,
  to,
  day,
}: {
  taskId: string;
  dueOn: string;
  to: string;
  day: (value: string) => string;
}) {
  const t = useTranslations("App.Tasks.Away");
  const [isPending, startTransition] = useTransition();

  function moveTo(next: string, onDone?: () => void) {
    startTransition(async () => {
      try {
        const result = await setTaskDueOn({ taskId, dueOn: next });
        if (!result.ok) throw new Error("move_failed");
        onDone?.();
      } catch (error) {
        console.error("Failed to move task due date", error);
        toast.error(t("moveError"));
      }
    });
  }

  return (
    <Button
      type="button"
      variant="link"
      size="sm"
      loading={isPending}
      className="h-auto min-h-6 shrink-0 p-0 font-medium"
      onClick={() =>
        moveTo(to, () =>
          toast.success(t("moved", { date: day(to) }), {
            action: { label: t("undo"), onClick: () => moveTo(dueOn) },
          }),
        )
      }
    >
      {t("move", { date: day(to) })}
    </Button>
  );
}
