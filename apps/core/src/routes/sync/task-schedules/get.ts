import type { Hono } from "hono";

import { calendarInvalidationOutboxService } from "@/services/calendar-invalidation-outbox.service";
import { failSeoAnalysesOfEndedTasks } from "@/services/project-seo-import.service";
import { taskScheduleReleaseService } from "@/services/task-schedule-runs.service";

import { handleSyncRequest } from "../handler.js";

const TASK_SCHEDULES_SYNC_LOCK_KEY = "task-schedules-sync";

export default function mount(app: Hono) {
  app.get("/task-schedules", async (c) => {
    return await handleSyncRequest(
      c,
      TASK_SCHEDULES_SYNC_LOCK_KEY,
      async (context) => {
        const executionOptions = {
          abortSignal: context.abortSignal,
          deadlineMs: context.deadlineMs,
          shouldContinue: context.shouldContinue,
        };
        const { invalidationIds, ...scheduleRelease } =
          await taskScheduleReleaseService.releaseDueSchedules(
            executionOptions,
          );

        const runAtOutcome = context.shouldContinue()
          ? await taskScheduleReleaseService.releaseDueRunAts(executionOptions)
          : null;
        const { invalidationIds: runAtIds = [], ...runAtRelease } =
          runAtOutcome ?? {};
        invalidationIds.push(...runAtIds);

        const invalidations =
          invalidationIds.length > 0 && context.shouldContinue()
            ? await calendarInvalidationOutboxService.syncInvalidations({
                invalidationIds,
                newestFirst: true,
                shouldContinue: context.shouldContinue,
              })
            : null;

        // SEO monitor Runs are Tasks: an analysis whose Task ended without a result is failed.
        const failedSeoAnalyses = context.shouldContinue()
          ? await failSeoAnalysesOfEndedTasks()
          : null;

        context.log.set({
          result: {
            scheduleRelease,
            runAtRelease: runAtOutcome ? runAtRelease : null,
            invalidations,
            failedSeoAnalyses,
          },
        });
      },
      { errorDetail: "safe-fields" },
    );
  });
}
