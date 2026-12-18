"use server";

import { TaskVisibility } from "@sokosumi/core-client";
import { err, ok, type Result } from "neverthrow";
import * as z from "zod";

import { latestResult } from "@/app/schedules/utils/schedule-results-document";
import { taskHref } from "@/app/tasks/utils/task-href";
import {
  type ActionResultDto,
  toActionResult,
} from "@/lib/actions/action-result";
import type { ActionError } from "@/lib/actions/errors/action-error";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import { taskService } from "@/lib/services/task.service";
import {
  type AuthenticatedRequest,
  withSession,
} from "@/middleware/auth-middleware";

const PAGE_SIZE = 100;
/** Task reads in flight at once, so a long-running Schedule does not flood Core. */
const READS_AT_ONCE = 10;

export interface ScheduleRunResultDto {
  /** App path of the Task, made absolute by the browser. */
  taskPath: string;
  name: string;
  finishedAt: string;
  result: string;
}

async function listDoneTaskIds(scheduleId: string): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | null = null;
  do {
    const { tasks, pagination } = await taskService.listTasks({
      scheduleId,
      status: "COMPLETED",
      scope: "workspace",
      sort: "createdAt",
      limit: PAGE_SIZE,
      cursor,
    });
    // A result is a done comment, so a Task with no comment has none to read.
    ids.push(
      ...tasks.filter((task) => task.commentsCount > 0).map((task) => task.id),
    );
    cursor = pagination?.nextCursor ?? null;
  } while (cursor);
  return ids;
}

async function readTasks(ids: string[]) {
  const tasks = [];
  for (let start = 0; start < ids.length; start += READS_AT_ONCE)
    tasks.push(
      ...(await Promise.all(
        ids
          .slice(start, start + READS_AT_ONCE)
          .map((id) => taskService.getReadableTask(id)),
      )),
    );
  return tasks;
}

interface LoadScheduleResultsParameters extends AuthenticatedRequest {
  scheduleId: string;
}

/**
 * Every done Task the Schedule created that has a result. Core lists and
 * reads each Task as the reader; a Task that is gone or hidden is left out,
 * and any other failed read fails the whole list, so no result goes missing
 * silently. The Document lands in the active workspace's Files, which every
 * organization member reads, so a private run there is refused rather than
 * copied out.
 */
export const loadScheduleResults = withSession<
  LoadScheduleResultsParameters,
  ActionResultDto<ScheduleRunResultDto[], ActionError>
>(async ({ scheduleId, session }) => {
  if (!z.uuid().safeParse(scheduleId).success)
    return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));

  let loaded: Result<ScheduleRunResultDto[], ActionError>;
  try {
    const tasks = await readTasks(await listDoneTaskIds(scheduleId));
    if (
      session.session.activeOrganizationId &&
      tasks.some((task) => task?.visibility === TaskVisibility.PRIVATE)
    )
      return toActionResult(err({ code: CommonErrorCode.UNAUTHORIZED }));
    loaded = ok(
      tasks.flatMap((task) => {
        if (
          !task ||
          task.scheduleId !== scheduleId ||
          task.status !== "COMPLETED"
        )
          return [];
        const result = latestResult(task.events);
        if (!result) return [];
        return [
          {
            taskPath: taskHref(task),
            name: task.name,
            finishedAt: result.createdAt,
            result: result.comment,
          },
        ];
      }),
    );
  } catch (error) {
    console.error("Failed to load Schedule results", error);
    loaded = err({ code: CommonErrorCode.INTERNAL_SERVER_ERROR });
  }
  return toActionResult(loaded);
});
