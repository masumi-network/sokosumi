import { createRoute } from "@hono/zod-openapi";

import {
  toAdminCmoVideoFormat,
  updateCmoVideoFormat,
} from "@/helpers/cmo-video-formats";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  adminCmoVideoFormatSchema,
  cmoVideoFormatParamsSchema,
  updateAdminCmoVideoFormatRequestSchema,
} from "@/schemas/admin-cmo-video-format.schema";

const route = createRoute({
  method: "patch",
  path: "/{id}",
  operationId: "updateAdminCmoVideoFormat",
  description:
    "Rename a CMO video format, change its kinds or presenter need, or turn it on or off (admin only).",
  tags: ["Admin"],
  request: {
    params: cmoVideoFormatParamsSchema,
    body: {
      content: {
        "application/json": {
          schema: updateAdminCmoVideoFormatRequestSchema,
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(adminCmoVideoFormatSchema, "The updated format"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    422: jsonErrorResponse("Unprocessable Entity - validation failed"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id } = c.req.valid("param");
    const row = await updateCmoVideoFormat(id, c.req.valid("json"));
    return ok(c, toAdminCmoVideoFormat(row));
  });
}
