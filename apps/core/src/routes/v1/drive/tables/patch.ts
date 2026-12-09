import { createRoute, z } from "@hono/zod-openapi";
import { tableMutationSchema } from "@sokosumi/utils";
import { mutateDataTable } from "@/helpers/data-table";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import { dataTableSchema } from "@/schemas/data-table.schema";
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
                  "Puts the table on an open Project of this workspace; null takes it off.",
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
      409: jsonErrorResponse("Conflict"),
      422: jsonErrorResponse("Invalid table input"),
    },
  }),
);
export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const actor = await tableActor(c);
    return ok(
      c,
      await mutateDataTable(
        actor,
        c.req.valid("param").id,
        c.req.valid("json"),
      ),
    );
  });
}
