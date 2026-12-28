"use client";

import { useRecordTaskView } from "@/hooks/effects/use-record-task-view";

interface TaskViewTrackerProps {
  taskId: string;
  shouldRecord: boolean;
}

export function TaskViewTracker({
  taskId,
  shouldRecord,
}: TaskViewTrackerProps) {
  useRecordTaskView(taskId, shouldRecord);
  return null;
}
