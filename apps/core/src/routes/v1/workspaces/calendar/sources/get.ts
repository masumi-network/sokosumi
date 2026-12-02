import type { z } from "@hono/zod-openapi";
import { createRoute } from "@hono/zod-openapi";
import { CalendarSourceType, MemberRole } from "@sokosumi/database";
import { getCalendarSourceId } from "@/helpers/calendar-source";
import { requireAuthorizedUserContext } from "@/helpers/coworker-user-context-binding";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import prisma from "@/lib/db/prisma";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import { isNewsletterWorkspaceEnabled } from "@/lib/newsletter/feature";
import {
  type AuthenticationContext,
  requireUserAuthContext,
} from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import type { calendarTeamPersonSchema } from "@/schemas/workspace-calendar.schema";
import {
  CALENDAR_TYPES,
  type CalendarType,
  workspaceCalendarSourceSchema,
  workspaceCalendarSourcesQuerySchema,
  workspaceCalendarSourcesResponseSchema,
} from "@/schemas/workspace-calendar.schema";
import { canCreateTaskSchedules } from "@/services/task-schedule.service";

type CalendarTeamPerson = z.infer<typeof calendarTeamPersonSchema>;

import {
  scheduledNewsletterIssueWhere,
  scheduledSocialPostWhere,
} from "../social-post-range.js";

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "get",
    path: "/calendar/sources",
    description:
      "List workspace and Project Calendar sources, including sources only available for event display and filtering, and the features this viewer may show",
    tags: ["Workspaces"],
    request: { query: workspaceCalendarSourcesQuerySchema },
    responses: {
      200: jsonSuccessResponse(
        workspaceCalendarSourcesResponseSchema,
        "Workspace Calendar sources with scheduling availability and feature list",
      ),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      422: jsonErrorResponse("Unprocessable Entity"),
    },
  }),
);

/** Features the Show filter may offer this viewer. */
async function featuresForViewer(
  authContext: AuthenticationContext,
  workspaceId: string,
): Promise<CalendarType[]> {
  if (authContext.actor !== "user") {
    return ["tasks"];
  }
  const available = new Set<CalendarType>([
    "tasks",
    "social",
    "contacts",
    "marketing",
    "sokoBot",
    "leave",
    "meetings",
  ]);
  if (await isNewsletterWorkspaceEnabled(workspaceId)) {
    available.add("newsletter");
  }
  return CALENDAR_TYPES.filter((type) => available.has(type));
}

/**
 * The team for the Calendar's People section and Team view: the
 * organization's members, then the Company rows without an account. A
 * personal workspace has only its owner.
 */
async function calendarPeople(
  authContext: AuthenticationContext,
  workspaceId: string,
  organizationId: string | null,
  userId: string,
): Promise<{ people: CalendarTeamPerson[]; canViewAs: boolean }> {
  if (authContext.actor !== "user") return { people: [], canViewAs: false };
  if (!organizationId) {
    const me = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, image: true, email: true },
    });
    return { people: me ? [me] : [], canViewAs: false };
  }
  const [members, unlinked] = await Promise.all([
    prisma.member.findMany({
      where: { organizationId },
      select: {
        role: true,
        user: { select: { id: true, name: true, image: true, email: true } },
      },
    }),
    prisma.companyPerson.findMany({
      where: { workspaceId, userId: null },
      select: { id: true, name: true },
    }),
  ]);
  const me = members.find((member) => member.user.id === userId);
  return {
    people: [
      ...members.map((member) => member.user),
      ...unlinked.map((row) => ({
        id: `person:${row.id}`,
        name: row.name,
        image: null,
        email: null,
      })),
    ].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    canViewAs: me?.role === MemberRole.OWNER || me?.role === MemberRole.ADMIN,
  };
}

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const workspaceContext = requireWorkspaceContext(c.var.workspaceContext);
    const userContext = await requireAuthorizedUserContext(c.var.authContext);
    const query = c.req.valid("query");
    const includeSocialPosts = query.includeSocialPosts === "true";
    if (includeSocialPosts) {
      requireUserAuthContext(c.var.authContext);
    }
    const workspaceId = workspaceContext.workspaceId;
    const [isSchedulable, features, team] = await Promise.all([
      canCreateTaskSchedules(c.var),
      featuresForViewer(c.var.authContext, workspaceId),
      calendarPeople(
        c.var.authContext,
        workspaceId,
        workspaceContext.organizationId,
        userContext.userId,
      ),
    ]);
    const includeNewsletterHorizon =
      includeSocialPosts && features.includes("newsletter");

    const [workspace, projects, latestPostDates, latestIssueDates] =
      await Promise.all([
        prisma.workspace.findUnique({
          where: { id: workspaceId },
          select: {
            organization: { select: { name: true, logo: true } },
            user: { select: { name: true, image: true } },
          },
        }),
        prisma.project.findMany({
          where: { workspaceId },
          orderBy: [{ name: "asc" }, { id: "asc" }],
          select: {
            id: true,
            name: true,
            logo: true,
            closingAt: true,
            closedAt: true,
          },
        }),
        includeSocialPosts
          ? prisma.socialPost.groupBy({
              by: ["projectId"],
              where: scheduledSocialPostWhere(
                workspaceId,
                userContext.userId,
                query.scope,
              ),
              _max: { scheduledAt: true },
            })
          : [],
        includeNewsletterHorizon
          ? prisma.newsletterIssue.groupBy({
              by: ["projectId"],
              where: scheduledNewsletterIssueWhere(
                workspaceId,
                userContext.userId,
                query.scope,
              ),
              _max: { scheduledAt: true },
            })
          : [],
      ]);
    if (!workspace) {
      throw notFound("Workspace not found");
    }

    const workspaceOwner = workspace.organization ?? workspace.user;
    const latestPostByProject = new Map(
      latestPostDates.map((post) => [post.projectId, post._max.scheduledAt]),
    );
    const latestIssueByProject = new Map(
      latestIssueDates.map((issue) => [
        issue.projectId,
        issue._max.scheduledAt,
      ]),
    );
    const sources = [
      workspaceCalendarSourceSchema.parse({
        sourceId: getCalendarSourceId({
          sourceWorkspaceId: workspaceId,
          sourceType: CalendarSourceType.WORKSPACE,
          sourceProjectId: null,
        }),
        sourceType: CalendarSourceType.WORKSPACE,
        displayName: workspaceOwner?.name ?? "Workspace",
        logoUrl: workspace.organization?.logo || workspace.user?.image || null,
        paletteToken: "blue",
        isSchedulable,
      }),
      ...projects.map((project) =>
        workspaceCalendarSourceSchema.parse({
          sourceId: getCalendarSourceId({
            sourceWorkspaceId: workspaceId,
            sourceType: CalendarSourceType.PROJECT,
            sourceProjectId: project.id,
          }),
          sourceType: CalendarSourceType.PROJECT,
          displayName: project.name,
          logoUrl: project.logo || null,
          paletteToken: "violet",
          isSchedulable:
            isSchedulable &&
            project.closingAt === null &&
            project.closedAt === null,
          ...(includeSocialPosts
            ? {
                latestScheduledSocialPostAt:
                  latestPostByProject.get(project.id) ?? null,
              }
            : {}),
          ...(includeNewsletterHorizon
            ? {
                latestScheduledNewsletterIssueAt:
                  latestIssueByProject.get(project.id) ?? null,
              }
            : {}),
        }),
      ),
    ];

    return ok(c, { sources, features, ...team });
  });
}
