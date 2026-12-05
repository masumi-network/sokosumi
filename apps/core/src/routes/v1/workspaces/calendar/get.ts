import { createRoute, z } from "@hono/zod-openapi";
import { requireAuthorizedUserContext } from "@/helpers/coworker-user-context-binding";
import { notFound } from "@/helpers/error";
import {
  jsonErrorResponse,
  jsonPaginatedSuccessResponse,
} from "@/helpers/openapi";
import { isOrganizationOwnerOrAdmin } from "@/helpers/organization-role";
import { ok } from "@/helpers/response";
import prisma from "@/lib/db/prisma";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import {
  workspaceCalendarEntrySchema,
  workspaceCalendarQuerySchema,
} from "@/schemas/workspace-calendar.schema";
import {
  getCalendarAccessWhere,
  parseWorkspaceCalendarQuery,
  readWorkspaceCalendar,
  requestsFeatures,
} from "./read.js";
import { assertCanViewAs } from "./read-meetings.js";

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "get",
    path: "/calendar",
    description:
      "List the Calendar of the active workspace: Task Schedule Runs (planned ones and the ones that created their Task) and Queued Tasks, plus the features asked for with `types` (social, newsletter, contacts, marketing, sokoBot, leave, meetings). Every entry names its `person`; `collapse=day` folds a schedule's runs per day into one entry with `count`.",
    tags: ["Workspaces"],
    request: {
      query: workspaceCalendarQuerySchema,
    },
    responses: {
      200: jsonPaginatedSuccessResponse(
        z.array(workspaceCalendarEntrySchema),
        "Active workspace Calendar items",
      ),
      400: jsonErrorResponse("Bad Request"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      422: jsonErrorResponse("Unprocessable Entity"),
    },
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { authContext } = c.var;
    const userContext = await requireAuthorizedUserContext(authContext);
    const query = c.req.valid("query");
    if (requestsFeatures(query)) {
      requireUserAuthContext(authContext);
    }
    const workspaceContext = requireWorkspaceContext(c.var.workspaceContext);
    const role =
      authContext.actor === "user" &&
      workspaceContext.organizationId !== null &&
      authContext.organizationId === workspaceContext.organizationId
        ? authContext.activeOrganizationMembership?.role
        : undefined;
    let viewerManagesCompany =
      role === undefined ? undefined : isOrganizationOwnerOrAdmin(role);
    if (query.viewAs && query.viewAs !== userContext.userId) {
      await assertCanViewAs(
        userContext.userId,
        workspaceContext.organizationId,
        role,
      );
      viewerManagesCompany = true;
    }
    const calendarQuery = parseWorkspaceCalendarQuery(query);
    const project = query.projectId
      ? await prisma.project.findFirst({
          where: {
            id: query.projectId,
            workspaceId: workspaceContext.workspaceId,
          },
          select: { id: true },
        })
      : null;
    if (query.projectId && !project) {
      throw notFound("Project not found");
    }
    const access = await getCalendarAccessWhere(
      authContext,
      workspaceContext.workspaceId,
    );
    const { items, pagination } = await readWorkspaceCalendar(
      workspaceContext.workspaceId,
      userContext.userId,
      calendarQuery,
      {
        projectId: project?.id,
        sourceId: query.sourceId,
        access,
        viewerManagesCompany,
      },
    );

    return ok(c, items, pagination);
  });
}
