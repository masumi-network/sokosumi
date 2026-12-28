import { z } from "@hono/zod-openapi";
import { notFound } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { calendarConnectionSchema } from "@/schemas/workspace-calendar.schema";
import type { CalendarSyncStatus } from "@/services/connected-calendar-events";
import {
  CALENDAR_PROVIDERS,
  isCalendarProvider,
} from "@/services/connected-calendar-store";

export const connectionParamsSchema = z.object({
  id: z.uuid().openapi({ param: { name: "id", in: "path" } }),
});

const PROVIDER_NAMES = {
  googlecalendar: "Google Calendar",
  outlook: "Outlook",
} as const;

export const CONNECTION_SELECT = {
  id: true,
  sokoBotId: true,
  composioAccountId: true,
  provider: true,
  calendarVisibility: true,
  hiddenCalendarEventIds: true,
  status: true,
  connectedAt: true,
} as const;

/** The caller's own connected calendars in this workspace: the ones on their personal bot. */
export function ownConnectionsWhere(workspaceId: string, userId: string) {
  return {
    status: "ACTIVE" as const,
    provider: { in: [...CALENDAR_PROVIDERS] },
    sokoBot: { workspaceId, userId, archivedAt: null, deletedAt: null },
  };
}

/** Every calendar the caller connected, including ones that need a new sign-in; reads and writes use the active ones only. */
export function listedConnectionsWhere(workspaceId: string, userId: string) {
  return {
    ...ownConnectionsWhere(workspaceId, userId),
    status: { in: ["ACTIVE" as const, "FAILED" as const, "REVOKED" as const] },
  };
}

export function connectionDto(
  row: {
    id: string;
    provider: string;
    status: string;
    connectedAt: Date | null;
    calendarVisibility: "PRIVATE" | "BUSY" | "SHARED";
    hiddenCalendarEventIds: string[];
  },
  sync?: CalendarSyncStatus,
) {
  if (!isCalendarProvider(row.provider)) return null;
  return calendarConnectionSchema.parse({
    id: row.id,
    provider: row.provider,
    name: PROVIDER_NAMES[row.provider],
    calendarVisibility: row.calendarVisibility,
    hiddenEventCount: row.hiddenCalendarEventIds.length,
    status: row.status === "ACTIVE" ? "CONNECTED" : "NEEDS_RECONNECT",
    connectedAt: row.connectedAt?.toISOString() ?? null,
    sync: syncDto(row.status === "ACTIVE" ? sync : undefined),
  });
}

export function syncDto(sync: CalendarSyncStatus | undefined) {
  return sync
    ? {
        state: sync.state,
        syncedAt: sync.syncedAt?.toISOString() ?? null,
        refreshAvailableAt: sync.refreshAvailableAt?.toISOString() ?? null,
      }
    : null;
}

/** One of the caller's own connections, or 404: a teammate's is not theirs to change. */
export async function requireOwnConnection(
  id: string,
  workspaceId: string,
  userId: string,
) {
  const row = await prisma.sokoBotIntegration.findFirst({
    where: { id, ...ownConnectionsWhere(workspaceId, userId) },
    select: CONNECTION_SELECT,
  });
  if (!row || !isCalendarProvider(row.provider))
    throw notFound("Calendar connection not found");
  return { ...row, ownerId: userId };
}
