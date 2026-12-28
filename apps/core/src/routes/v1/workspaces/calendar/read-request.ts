import type { z } from "@hono/zod-openapi";

import { requireAuthorizedUserContext } from "@/helpers/coworker-user-context-binding";
import { notFound } from "@/helpers/error";
import { isOrganizationOwnerOrAdmin } from "@/helpers/organization-role";
import prisma from "@/lib/db/prisma";
import type { EnvVariables } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import type { workspaceCalendarQuerySchema } from "@/schemas/workspace-calendar.schema";

import {
  getCalendarAccessWhere,
  parseWorkspaceCalendarQuery,
  readWorkspaceCalendar,
  requestsFeatures,
} from "./read.js";
import { assertCanViewAs } from "./read-meetings.js";

export async function readCalendarRequest(
  vars: Pick<EnvVariables["Variables"], "authContext" | "workspaceContext">,
  query: z.infer<typeof workspaceCalendarQuerySchema>,
  projectId = query.projectId,
) {
  const { authContext } = vars;
  const { userId } = await requireAuthorizedUserContext(authContext);
  if (requestsFeatures(query)) requireUserAuthContext(authContext);
  const { workspaceId, organizationId } = requireWorkspaceContext(
    vars.workspaceContext,
  );
  const role =
    authContext.actor === "user" &&
    organizationId !== null &&
    authContext.organizationId === organizationId
      ? authContext.activeOrganizationMembership?.role
      : undefined;
  let viewerManagesCompany =
    role === undefined ? undefined : isOrganizationOwnerOrAdmin(role);
  if (query.viewAs && query.viewAs !== userId) {
    await assertCanViewAs(userId, organizationId, role);
    viewerManagesCompany = true;
  }
  if (
    projectId &&
    !(await prisma.project.findFirst({
      where: { id: projectId, workspaceId },
      select: { id: true },
    }))
  ) {
    throw notFound("Project not found");
  }
  const access = await getCalendarAccessWhere(authContext, workspaceId);
  return readWorkspaceCalendar(
    workspaceId,
    userId,
    parseWorkspaceCalendarQuery(query),
    {
      projectId,
      sourceId: query.sourceId,
      access,
      viewerManagesCompany,
    },
  );
}
