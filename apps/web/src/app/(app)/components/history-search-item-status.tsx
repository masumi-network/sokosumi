"use client";

import type { HistoryItem } from "@sokosumi/core-client";
import { SokosumiJobStatus, TaskStatus } from "@sokosumi/core-client";
import { TaskStatusBadge } from "@/app/tasks/components/task-status-badge";
import { JobStatusBadge } from "@/components/jobs/job-status-badge";

const SEARCH_STATUS_BADGE_CLASSNAME = "ml-auto shrink-0";

export function HistorySearchItemStatus({ item }: { item: HistoryItem }) {
  if (item.kind === "task") {
    const status = item.status as TaskStatus;
    return (
      <TaskStatusBadge
        status={status}
        className={SEARCH_STATUS_BADGE_CLASSNAME}
      />
    );
  }

  // Before the job badge: an image has no lifecycle of its own, so Core types
  // its status as the literal `"active"`, which `JobStatusBadge` has no case
  // for and labels "Unknown". Every generated image in the palette wore that
  // word.
  if (item.kind === "image") {
    return null;
  }

  return (
    <JobStatusBadge
      status={item.status as SokosumiJobStatus}
      className={SEARCH_STATUS_BADGE_CLASSNAME}
    />
  );
}
