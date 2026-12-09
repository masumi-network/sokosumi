import { createRoute, z } from "@hono/zod-openapi";
import { tableMutationSchema } from "@sokosumi/utils";
import { mutateDataTable } from "@/helpers/data-table";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import prisma from "@/lib/db/prisma";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { dataTableSchema } from "@/schemas/data-table.schema";
import { requireNotCmoProject } from "@/services/cmo-cuso.service";
import { tableActor } from "./context";

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "patch",
    path: "/{id}",
    tags: ["Tables"],
    request: {
      headers: z.object({
        "X-Table-Task-Id": z.string().max(200).optional().openapi({
          description:
            "Assigned task context. Required for direct coworker and Soko Bot table operations; enforces persisted selected-row scope.",
        }),
      }),
      params: z.object({ id: z.uuid() }),
      body: {
        content: {
          "application/json": {
            schema: tableMutationSchema.extend({
              projectId: z.uuid().nullable().optional().openapi({
                description:
                  "Puts the table on an open Project of this workspace; null takes it off. A person only: Coworkers and Soko Bots get 403. A CMO Project, as either end, gets 409 cmo_project_read_only.",
              }),
            }),
          },
        },
      },
    },
    responses: {
      200: jsonSuccessResponse(dataTableSchema, "Table operation completed"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not found"),
      409: jsonErrorResponse(
        "Conflict, or cmo_project_read_only when projectId moves the table onto or off a CMO Project",
      ),
      422: jsonErrorResponse("Invalid table input"),
    },
  }),
);
export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const actor = await tableActor(c);
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    if (body.projectId !== undefined) {
      // Which Project a table belongs to is a person's call, never an agent's.
      requireUserAuthContext(c.var.authContext);
      // CMO Projects are read-only (ADR 0066): a table moves neither onto nor off one.
      const current = await prisma.dataTable.findFirst({
        where: { id, workspaceId: actor.workspaceId },
        select: { projectId: true },
      });
      for (const projectId of [body.projectId, current?.projectId])
        if (projectId) await requireNotCmoProject(projectId, actor.workspaceId);
    }
    return ok(c, await mutateDataTable(actor, id, body));
  });
}
