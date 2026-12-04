import { createRoute, z } from "@hono/zod-openapi";
import { requireAuthorizedUserContext } from "@/helpers/coworker-user-context-binding";
import {
  requestJobScope,
  usesSharedMainnetJobs,
} from "@/helpers/job-projection";
import {
  jsonErrorResponse,
  jsonPaginatedSuccessResponse,
} from "@/helpers/openapi";
import { readCursorPage } from "@/helpers/pagination";
import {
  encodeProjectActivityCursor,
  PROJECT_LIST_STATES,
  type ProjectActivityRow,
  projectActivityPageQuery,
  projectCountQuery,
} from "@/helpers/project-activity";
import { countProjectJobs } from "@/helpers/project-jobs";
import { ok } from "@/helpers/response";
import prisma from "@/lib/db/prisma";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import { requireWorkspaceContext } from "@/middleware/workspace";
import { cursorPaginationQuerySchema } from "@/schemas/pagination.schema";
import {
  mapProjectForApi,
  projectListItemSchema,
} from "@/schemas/project.schema";
import { cmoProjectIds } from "@/services/cmo-cuso.service";
import {
  createProjectListCountsInclude,
  resolveProjectReaderAccess,
} from "@/types/project";

const query = cursorPaginationQuerySchema
  .extend({
    cursor: z
      .string()
      .max(1024)
      .optional()
      .openapi({
        param: { name: "cursor", in: "query" },
        description:
          "Opaque activity cursor returned in nextCursor by the previous page",
      }),
    q: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .openapi({
        param: { name: "q", in: "query" },
        description:
          "Case-insensitive substring match on project name, identifier, briefing or website. Name and identifier matches come first, before pagination.",
      }),
    state: z
      .enum(PROJECT_LIST_STATES)
      .optional()
      .openapi({
        param: { name: "state", in: "query" },
        description:
          "open: projects without closedAt, including closing and close-failed ones, minus the acting user's Hidden projects. hidden: the acting user's Hidden projects without closedAt (ADR 0036). closed: projects with closedAt, Hidden or not. Omitted: every project. Non-user actors have no Hidden projects.",
      }),
    pinnedFirst: z
      .enum(["true", "false"])
      .optional()
      .openapi({
        param: { name: "pinnedFirst", in: "query" },
        description:
          "true: the acting user's Pinned projects lead, by starredAt ascending, before the rest in activity order. Ignored for non-user actors, whose rows are never Pinned.",
      }),
  })
  .openapi("ProjectPaginationQuery");

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "get",
    path: "/",
    description:
      "List workspace projects by latest visible task/job event, ready task output or project lifecycle activity (creation fallback; ID descending breaks ties), optionally led by the reader's Pins and filtered to open, Hidden or closed projects, paginated globally",
    tags: ["Projects"],
    request: {
      query,
    },
    responses: {
      200: jsonPaginatedSuccessResponse(
        z.array(projectListItemSchema),
        "Projects in the workspace",
      ),
      400: jsonErrorResponse("Invalid pagination cursor"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      500: jsonErrorResponse("Internal Server Error"),
    },
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    await requireAuthorizedUserContext(c.var.authContext);
    const workspaceContext = requireWorkspaceContext(c.var.workspaceContext);
    const queryParams = c.req.valid("query");

    const search = queryParams.q;
    const state = queryParams.state;
    const workspaceId = workspaceContext.workspaceId;
    const { prismaWhere: visibility, sqlWhere: activityVisibility } =
      await resolveProjectReaderAccess(
        c.var.authContext,
        workspaceContext.workspaceId,
      );
    const jobScope = requestJobScope(c.var.networkScope);
    const legacyJobs = usesSharedMainnetJobs(jobScope);
    // A Pin or Hide belongs to a person (ADR 0036), so only a user context
    // resolves one. A coworker or vendor reading the same list sees every row
    // unpinned and nothing Hidden, rather than the bound user's as its own.
    const readerUserId =
      c.var.authContext.actor === "user" ? c.var.authContext.userId : null;
    const { data, pagination } = await readCursorPage(
      c.var.networkScope,
      queryParams,
      {
        read: (take, cursor) =>
          prisma.$queryRaw<ProjectActivityRow[]>(
            projectActivityPageQuery({
              workspaceId,
              cursor,
              take,
              visibility: activityVisibility,
              jobScope,
              search,
              state,
              readerUserId,
              pinnedFirstUserId:
                queryParams.pinnedFirst === "true" ? readerUserId : null,
            }),
          ),
        // Prisma `contains` compiles to unescaped ILIKE, so `%` / `_` in `q`
        // would inflate the total relative to the escaped ranked query.
        // Raw for every page, not only a search: the open/hidden/closed predicate
        // then lives once, in the clause the ranked query shares.
        count: () =>
          prisma
            .$queryRaw<Array<{ count: bigint }>>(
              projectCountQuery(workspaceId, { search, state, readerUserId }),
            )
            .then((result) => Number(result[0]?.count ?? 0n)),
        encodeNextCursor: (row) =>
          encodeProjectActivityCursor(workspaceId, row),
        mapPage: async (page) => {
          if (!page.length) return [];
          const projectIds = page.map(({ id }) => id);
          // Prisma groups relation counts in subqueries before joining the filtered Projects.
          const projectId = { in: projectIds };
          const projectListCountsInclude = createProjectListCountsInclude(
            workspaceId,
            {
              taskWhere: { AND: [visibility.taskWhere, { projectId }] },
              jobWhere: { AND: [visibility.jobWhere, { projectId }] },
            },
            legacyJobs,
          );
          const [rows, stars, cmoIds, jobsByProjectId] = await Promise.all([
            prisma.project.findMany({
              where: { workspaceId, id: { in: projectIds } },
              include: projectListCountsInclude,
            }),
            // Bounded by the page, and served by the (userId, projectId) unique
            // index, so this never grows with how much the reader has Pinned.
            readerUserId
              ? prisma.projectStar.findMany({
                  where: {
                    userId: readerUserId,
                    projectId: { in: projectIds },
                  },
                  select: { projectId: true, starredAt: true },
                })
              : [],
            cmoProjectIds(projectIds),
            jobScope && !legacyJobs
              ? countProjectJobs(
                  jobScope,
                  workspaceId,
                  projectIds,
                  activityVisibility.scopedJob,
                )
              : null,
          ]);
          const byId = new Map(rows.map((row) => [row.id, row]));
          const starredAtByProjectId = new Map(
            stars.map((star) => [star.projectId, star.starredAt]),
          );
          const projectsWithCounts = page.flatMap(({ id, lastActivityAt }) => {
            const row = byId.get(id);
            if (!row) return [];

            const { _count, ...project } = row;
            return [
              {
                ...mapProjectForApi(project, { cmo: cmoIds.has(id) }),
                taskCount: _count.tasks,
                jobCount: legacyJobs
                  ? _count.jobs
                  : (jobsByProjectId?.get(id) ?? 0),
                lastActivityAt,
                starredAt: starredAtByProjectId.get(id) ?? null,
              },
            ];
          });
          return z.array(projectListItemSchema).parse(projectsWithCounts);
        },
      },
    );

    return ok(c, data, pagination);
  });
}
