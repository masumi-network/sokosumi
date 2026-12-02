import { createRoute, z } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import prisma from "@/lib/db/prisma";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import { calendarConnectionSchema } from "@/schemas/workspace-calendar.schema";
import {
  CONNECTION_SELECT,
  connectionDto,
  listedConnectionsWhere,
} from "./shared.js";

const route = createRoute({
  method: "get",
  path: "/calendar/connections",
  description:
    "The caller's connected Google and Outlook calendars in the active workspace, with what teammates see of each (private, busy, shared) and how many events are hidden one by one",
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
    return ok(
      c,
      rows.flatMap((row) => {
        const dto = connectionDto(row);
        return dto ? [dto] : [];
      }),
    );
  });
}
