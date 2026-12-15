import { createRoute } from "@hono/zod-openapi";

import { mapAdminAgentDetail } from "@/helpers/admin-agent";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { setAgentShown } from "@/lib/agent-catalog/admin";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  adminAgentDetailSchema,
  adminAgentIdParamSchema,
  patchAdminAgentBodySchema,
} from "@/schemas/admin-agent.schema";

const route = createRoute({
  method: "patch",
  path: "/{id}",
  operationId: "patchAdminAgent",
  description: "Show or hide an agent in the catalog (admin only).",
  tags: ["Admin"],
  request: {
    params: adminAgentIdParamSchema,
    body: {
      content: {
        "application/json": {
          schema: patchAdminAgentBodySchema,
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      adminAgentDetailSchema,
      "Updated agent detail with the new catalog visibility",
    ),
    400: jsonErrorResponse("Bad Request"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id } = c.req.valid("param");
    const { isShown } = c.req.valid("json");

    const updatedAgent = await setAgentShown(c.var.networkScope, id, isShown);

    return ok(
      c,
      adminAgentDetailSchema.parse(mapAdminAgentDetail(updatedAgent)),
    );
  });
}
