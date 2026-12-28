import { createRoute, z } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import prisma from "@/lib/db/prisma";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import {
  calendarConnectionSchema,
  SOKOSUMI_CALENDAR_ID,
} from "@/schemas/workspace-calendar.schema";
import { connectedCalendarEvents } from "@/services/connected-calendar-events";
import {
  CONNECTION_SELECT,
  connectionDto,
  listedConnectionsWhere,
} from "./shared.js";

const route = createRoute({
  method: "get",
  path: "/calendar/connections",
  description:
    "The caller's calendars in the active workspace: their own Sokosumi calendar first, then the connected Google and Outlook ones, with what teammates see of each (private, busy, shared), how many events are hidden one by one and, while calendar sync is on, when each was last synced",
  tags: ["Workspaces"],
  responses: {
    200: jsonSuccessResponse(
      z.array(calendarConnectionSchema),
      "The caller's calendar connections",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const user = requireUserAuthContext(c.var.authContext);
    const workspace = requireWorkspaceContext(c.var.workspaceContext);
    const rows = await prisma.sokoBotIntegration.findMany({
      where: listedConnectionsWhere(workspace.workspaceId, user.userId),
      orderBy: [{ provider: "asc" }, { id: "asc" }],
      select: CONNECTION_SELECT,
    });
    const syncs = await connectedCalendarEvents.syncStatus(
      user.userId,
      rows.filter((row) => row.status === "ACTIVE").map((row) => row.id),
    );
    return ok(c, [
      // The caller's own Sokosumi calendar is always the first row; each of
      // its events carries its own visibility.
      calendarConnectionSchema.parse({
        id: SOKOSUMI_CALENDAR_ID,
        provider: "sokosumi",
        name: "Sokosumi calendar",
        calendarVisibility: "BUSY",
        hiddenEventCount: 0,
        status: "CONNECTED",
        connectedAt: null,
        sync: null,
      }),
      ...rows.flatMap((row) => {
        const dto = connectionDto(row, syncs.get(row.id));
        return dto ? [dto] : [];
      }),
    ]);
  });
}
