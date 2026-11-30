import { createRoute, z } from "@hono/zod-openapi";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { v7 as uuidv7 } from "uuid";

import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import prisma from "@/lib/db/prisma";
import {
  type OpenAPIHonoWithAuth,
  withOrganizationSlugHeaderParameter,
} from "@/lib/hono";
import { requireOwnerUserContext } from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import { projectShareSchema } from "@/schemas/share.schema.js";

const paramsSchema = z.object({
  id: z.uuid().openapi({
    param: { name: "id", in: "path" },
    example: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
  }),
});

const errorResponses = {
  401: jsonErrorResponse("Unauthorized"),
  403: jsonErrorResponse("Forbidden"),
  404: jsonErrorResponse("Not Found"),
};

const getRoute = withOrganizationSlugHeaderParameter(
  createRoute({
    method: "get",
    path: "/{id}/share",
    description:
      "Read the Project's client progress link, or null when it has none.",
    tags: ["Projects"],
    request: { params: paramsSchema },
    responses: {
      200: jsonSuccessResponse(
        z.union([projectShareSchema, z.null()]),
        "The Project's client progress link",
      ),
      ...errorResponses,
    },
  }),
);

const putRoute = withOrganizationSlugHeaderParameter(
  createRoute({
    method: "put",
    path: "/{id}/share",
    description:
      "Create the Project's client progress link, or return the one it has. Anyone with the link sees the Project name and the name, status, due day and last change of each public, unarchived Task in it, now and later. Never indexed by search engines.",
    tags: ["Projects"],
    request: { params: paramsSchema },
    responses: {
      200: jsonSuccessResponse(
        projectShareSchema,
        "The Project's client progress link",
      ),
      ...errorResponses,
      409: jsonErrorResponse("Conflict"),
    },
  }),
);

const deleteRoute = withOrganizationSlugHeaderParameter(
  createRoute({
    method: "delete",
    path: "/{id}/share",
    description:
      "Stop the Project's client progress link. The old link answers 404 at once. Idempotent.",
    tags: ["Projects"],
    request: { params: paramsSchema },
    responses: {
      200: jsonSuccessResponse(z.object({}), "The link is stopped"),
      ...errorResponses,
      409: jsonErrorResponse("Conflict"),
    },
  }),
);

/** The Project in the request's Workspace, or 404. */
async function requireProjectId(workspaceId: string, id: string) {
  const project = await prisma.project.findFirst({
    where: { id, workspaceId },
    select: { id: true },
  });
  if (!project) throw notFound("Project not found");
  return project.id;
}

// A person shares a Project (agent surface: false). Writes on a CMO Project
// answer 409 through cmoProjectLock, mounted on the projects router.
export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(getRoute, async (c) => {
    requireOwnerUserContext(c.var.authContext);
    const { workspaceId } = requireWorkspaceContext(c.var.workspaceContext);
    const projectId = await requireProjectId(
      workspaceId,
      c.req.valid("param").id,
    );
    const share = await prisma.publicShare.findUnique({ where: { projectId } });
    return ok(c, share ? projectShareSchema.parse(share) : null);
  });

  app.openapi(putRoute, async (c) => {
    requireOwnerUserContext(c.var.authContext);
    const { workspaceId } = requireWorkspaceContext(c.var.workspaceContext);
    const projectId = await requireProjectId(
      workspaceId,
      c.req.valid("param").id,
    );
    // One INSERT … ON CONFLICT DO NOTHING keyed by the unique projectId, then
    // the winning row: parallel first creates agree, and a later create keeps
    // the token already sent to the client. (Prisma's upsert still selects
    // first and can race into the unique index.)
    await prisma.$executeRaw`
      INSERT INTO ${sharedTable("jobShare")}
        ("id", "token", "projectId", "allowSearchIndexing", "updatedAt")
      VALUES (${uuidv7()}, ${crypto.randomUUID()}, ${projectId}::uuid, ${false},
        clock_timestamp() AT TIME ZONE 'UTC')
      ON CONFLICT ("projectId") DO NOTHING`;
    const share = await prisma.publicShare.findUniqueOrThrow({
      where: { projectId },
    });
    return ok(c, projectShareSchema.parse(share));
  });

  app.openapi(deleteRoute, async (c) => {
    requireOwnerUserContext(c.var.authContext);
    const { workspaceId } = requireWorkspaceContext(c.var.workspaceContext);
    const projectId = await requireProjectId(
      workspaceId,
      c.req.valid("param").id,
    );
    await prisma.publicShare.deleteMany({ where: { projectId } });
    return ok(c, {});
  });
}
