import { createRoute } from "@hono/zod-openapi";

import { deleteCmoVideoFormat } from "@/helpers/cmo-video-formats";
import { jsonErrorResponse } from "@/helpers/openapi";
import { empty } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { cmoVideoFormatParamsSchema } from "@/schemas/admin-cmo-video-format.schema";

const route = createRoute({
  method: "delete",
  path: "/{id}",
  operationId: "deleteAdminCmoVideoFormat",
  description: "Delete a CMO video format and its cards (admin only).",
  tags: ["Admin"],
  request: {
    params: cmoVideoFormatParamsSchema,
  },
  responses: {
    204: { description: "Deleted" },
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    await deleteCmoVideoFormat(c.req.valid("param").id);
    return empty(c);
  });
}
