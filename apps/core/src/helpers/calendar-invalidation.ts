import * as Sentry from "@sentry/node";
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
 * Tells every open Calendar of the workspace that its meetings changed, so it
 * reads them again. Meetings are not stored, so no row change triggers this;
 * it goes through the same outbox as one.
 */
export async function announceMeetingsChanged(
  workspaceId: string,
): Promise<void> {
  await prisma.$executeRaw`
    SELECT ${sharedFunction("enqueue_calendar_invalidation")}(
      ${workspaceId}::uuid, NULL, NULL, ${JSON.stringify({ kind: "meetings_changed" })}::jsonb
    )
  `;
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
