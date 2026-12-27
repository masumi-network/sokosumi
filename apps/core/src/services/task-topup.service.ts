import {
  Channel,
  NotificationKind,
  type Prisma,
  TaskStatus,
} from "@sokosumi/database";
import type { CreditBucketProjectOption } from "@sokosumi/database/helpers";
import { waitUntil } from "@vercel/functions";

import {
  cancelNotificationEmails,
  EMAILED_NOTIFICATION_COLUMNS,
} from "@/helpers/notification-email-dispatch";
import {
  isPrismaRecordNotFoundError,
  requireWrittenRow,
} from "@/helpers/prisma";
import { tasksPausedByDailyLimit } from "@/lib/soko-bot/daily-credit-cap";

/**
 * Flip OUT_OF_CREDITS tasks to CREDITS_TOPPED_UP after a credit grant, scoped
 * to the organization when one is given, otherwise to the user. Tasks updated
 * concurrently (P2025) are skipped so the surrounding grant transaction is
 * never rolled back by a task race. A Task paused by a Soko Bot's daily limit
 * stays paused: credits do not raise that limit.
 */
/** With a `projectId`, Project credits resume only that Project's Tasks (ADR 0067). */
export async function markOutOfCreditsTasksAsToppedUp(
  params: CreditBucketProjectOption & {
    organizationId: string | null;
    tx: Prisma.TransactionClient;
    userId: string | null;
  },
): Promise<void> {
  let taskWhere:
    | { organizationId: string; projectId?: string }
    | { ownerId: string };
  if (params.organizationId) {
    taskWhere = {
      organizationId: params.organizationId,
      ...(params.projectId && { projectId: params.projectId }),
    };
  } else {
    if (params.userId === null) {
      throw new Error("Personal credit top-up requires a user id");
    }
    taskWhere = { ownerId: params.userId };
  }

  const tasks = await params.tx.task.findMany({
    where: {
      ...taskWhere,
      status: TaskStatus.OUT_OF_CREDITS,
    },
    select: {
      id: true,
    },
  });

  const limitPaused = await tasksPausedByDailyLimit(
    params.tx,
    tasks.map(({ id }) => id),
  );
  for (const task of tasks) {
    if (limitPaused.has(task.id)) continue;
    try {
      requireWrittenRow(
        await params.tx.task.update({
          where: {
            id: task.id,
            status: TaskStatus.OUT_OF_CREDITS,
          },
          data: {
            status: TaskStatus.CREDITS_TOPPED_UP,
            events: {
              create: {
                status: TaskStatus.CREDITS_TOPPED_UP,
                channel: Channel.SOKOSUMI,
                userId: params.userId,
                coworkerId: null,
              },
            },
          },
        }),
      );
    } catch (error) {
      if (isPrismaRecordNotFoundError(error)) {
        continue;
      }

      throw error;
    }

    // Keep the credit request and task status consistent within the grant.
    const cleared = await params.tx.notification.updateManyAndReturn({
      where: {
        kind: NotificationKind.TASK,
        referenceId: task.id,
        messageKey: "Notifications.Task.outOfCredits",
        isRead: false,
      },
      data: { isRead: true, readAt: new Date() },
      select: EMAILED_NOTIFICATION_COLUMNS,
    });

    // The credits are back, so the email saying they ran out is taken back.
    // Scheduled from inside the grant, so a grant that rolls back after this
    // has cancelled one email for a row that stays; the follow-up sync
    // reminds that reader a day later.
    waitUntil(cancelNotificationEmails(cleared));
  }
}
