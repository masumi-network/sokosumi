import { createRoute } from "@hono/zod-openapi";

import { afterResponse } from "@/helpers/after-response";
import {
  createCmoVideoFormat,
  runCmoVideoFormatAnalysis,
  toAdminCmoVideoFormat,
} from "@/helpers/cmo-video-formats";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created, ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireAdminAuthContext } from "@/middleware/auth";
import {
  adminCmoVideoFormatSchema,
  createAdminCmoVideoFormatRequestSchema,
} from "@/schemas/admin-cmo-video-format.schema";

const route = createRoute({
  method: "post",
  path: "/",
  operationId: "createAdminCmoVideoFormat",
  description:
    "Add a reference short video to the CMO format library by its X post link and start its analysis in the background. A link already in the library returns that format (admin only).",
  tags: ["Admin"],
  request: {
    body: {
      content: {
        "application/json": {
          schema: createAdminCmoVideoFormatRequestSchema,
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      adminCmoVideoFormatSchema,
      "The link is already in the library",
    ),
    201: jsonSuccessResponse(
      adminCmoVideoFormatSchema,
      "The new format, analyzing",
    ),
    400: jsonErrorResponse("Bad Request - not an X post link"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    422: jsonErrorResponse("Unprocessable Entity - validation failed"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireAdminAuthContext(c.var.authContext);
    const { row, created: isNew } = await createCmoVideoFormat(
      c.req.valid("json"),
      userId,
    );
    const data = toAdminCmoVideoFormat(row);
    if (!isNew) return ok(c, data);
    afterResponse(() => runCmoVideoFormatAnalysis(row.id));
    return created(c, data);
  });
}
