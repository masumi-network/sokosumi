import * as Sentry from "@sentry/node";
import type { Prisma } from "@sokosumi/database";
import { sharedFunction } from "@sokosumi/database/sql-tables";

import prisma from "@/lib/db/prisma";
import { calendarInvalidationOutboxService } from "@/services/calendar-invalidation-outbox.service";

/** Deliver committed Calendar invalidations immediately; the cron remains the retry path. */
export async function deliverCalendarInvalidationsNow(
  workspaceId: string,
): Promise<void> {
  try {
    await calendarInvalidationOutboxService.syncInvalidations({
      maxBatches: 1,
      newestFirst: true,
      shouldContinue: () => true,
      workspaceId,
    });
  } catch (error) {
    Sentry.captureException(error, {
      extra: {
        workspaceId,
        notificationType: "calendar-invalidation-delivery",
      },
    });
  }
}

/**
 * Queues "the meetings changed" for each workspace's open Calendars, in one
 * statement so a caller holding locks waits for one round trip. Meetings
 * have no database trigger, so whoever writes their stored copy calls this in
 * the same transaction: a change is never committed without its message.
 */
export async function enqueueMeetingsChanged(
  db: Pick<Prisma.TransactionClient, "$executeRaw">,
  workspaceIds: string[],
): Promise<void> {
  if (workspaceIds.length === 0) return;
  await db.$executeRaw`
    SELECT ${sharedFunction("enqueue_calendar_invalidation")}(
      id, NULL, NULL, ${JSON.stringify({ kind: "meetings_changed" })}::jsonb
    )
    FROM unnest(${workspaceIds}::uuid[]) AS id
  `;
}

/**
 * Tells every open Calendar of the workspace to read its meetings again, for
 * a change that wrote no row (a live read landing).
 */
export async function announceMeetingsChanged(
  workspaceId: string,
): Promise<void> {
  await enqueueMeetingsChanged(prisma, [workspaceId]);
  await deliverCalendarInvalidationsNow(workspaceId);
}

/** Resolve an organization workspace after membership removal, then drain its committed revocation. */
export async function deliverOrganizationCalendarInvalidationsNow(
  organizationId: string,
  revokedUserId?: string,
): Promise<void> {
  try {
    const workspace = await prisma.workspace.findUnique({
      where: { organizationId },
      select: { id: true },
    });

    if (workspace) {
      await calendarInvalidationOutboxService.syncInvalidations({
        maxBatches: 1,
        newestFirst: true,
        revokedUserId,
        shouldContinue: () => true,
        workspaceId: workspace.id,
      });
    }
  } catch (error) {
    Sentry.captureException(error, {
      extra: {
        organizationId,
        revokedUserId,
        notificationType: "calendar-access-revocation-delivery",
      },
    });
  }
}
