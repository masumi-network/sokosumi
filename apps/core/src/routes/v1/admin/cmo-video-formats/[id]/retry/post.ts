import { createRoute } from "@hono/zod-openapi";

import { afterResponse } from "@/helpers/after-response";
import {
  restartCmoVideoFormatAnalysis,
  runCmoVideoFormatAnalysis,
  toAdminCmoVideoFormat,
} from "@/helpers/cmo-video-formats";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  adminCmoVideoFormatSchema,
  cmoVideoFormatParamsSchema,
} from "@/schemas/admin-cmo-video-format.schema";

const route = createRoute({
  method: "post",
  path: "/{id}/retry",
  operationId: "retryAdminCmoVideoFormat",
  description:
    "Run a failed (or stuck) CMO video format analysis again in the background (admin only).",
  tags: ["Admin"],
  request: {
    params: cmoVideoFormatParamsSchema,
  },
  responses: {
    200: jsonSuccessResponse(
      adminCmoVideoFormatSchema,
      "The format, analyzing again",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse("Conflict - ready or still analyzing"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const row = await restartCmoVideoFormatAnalysis(c.req.valid("param").id);
    afterResponse(() => runCmoVideoFormatAnalysis(row.id));
    return ok(c, toAdminCmoVideoFormat(row));
  });
}
