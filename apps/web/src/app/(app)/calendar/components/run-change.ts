import type {
  WorkspaceCalendarEntry,
  WorkspaceCalendarItem,
} from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { useCalendarRefresh } from "@/hooks/use-calendar-refresh";
import {
  changeTaskScheduleRun,
  type TaskScheduleActionError,
} from "@/lib/actions/task-schedule/action";

export type RunChange =
  | { action: "skip" | "restore" }
  | { action: "move"; scheduledAt: Date };

/** A Run or a Queued Task: the entries with a Task's fields. */
export function isTaskEntry(
  item: WorkspaceCalendarEntry,
): item is WorkspaceCalendarEntry & WorkspaceCalendarItem {
  return item.kind === "RUN" || item.kind === "RUN_AT";
}

/** A Task Schedule Run the viewer may skip, move, or restore. */
export type ChangeableRun = WorkspaceCalendarItem & {
  scheduleId: string;
  scheduleRevision: number;
};

export function isChangeableRun(
  item: WorkspaceCalendarEntry,
): item is ChangeableRun {
  return (
    isTaskEntry(item) &&
    item.canChangeRun &&
    item.scheduleId !== null &&
    item.scheduleRevision !== null
  );
}

/** A moved Run is planned at a time other than the rule's. */
export function isMovedRun(item: WorkspaceCalendarItem): boolean {
  return (
    item.originalScheduledAt !== null &&
    item.originalScheduledAt.getTime() !== item.scheduledAt.getTime()
  );
}

/** Sends one Run change with the schedule revision the Calendar read. */
export function changeRun(item: ChangeableRun, change: RunChange) {
  return changeTaskScheduleRun({
    scheduleId: item.scheduleId,
    runId: item.id,
    expectedRevision: item.scheduleRevision,
    ...change,
  });
}

const RUN_CHANGE_ERROR_KEYS = {
  stale: "event.runStale",
  invalid_time: "event.runInvalidTime",
  failed: "event.runError",
} as const satisfies Record<TaskScheduleActionError["kind"], string>;

/** The `App.Calendar` message for a Run change Core refused. */
export function runChangeErrorKey(kind: TaskScheduleActionError["kind"]) {
  return RUN_CHANGE_ERROR_KEYS[kind];
}

/**
 * Tells the viewer a Run change failed. A stale one also reloads the
 * Calendar, since the Runs it shows moved on.
 */
export function useReportRunChangeFailure() {
  const t = useTranslations("App.Calendar");
  const refreshCalendar = useCalendarRefresh();
  return (kind: TaskScheduleActionError["kind"]) => {
    if (kind === "stale") {
      refreshCalendar();
    }
    toast.error(t(runChangeErrorKey(kind)), { duration: Infinity });
  };
}
