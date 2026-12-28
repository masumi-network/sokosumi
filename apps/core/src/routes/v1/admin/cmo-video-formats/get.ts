import { createRoute, z } from "@hono/zod-openapi";

import { listCmoVideoFormats } from "@/helpers/cmo-video-formats";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { adminCmoVideoFormatSchema } from "@/schemas/admin-cmo-video-format.schema";

const route = createRoute({
  method: "get",
  path: "/",
  operationId: "listAdminCmoVideoFormats",
  description:
    "List the CMO short-video format library, newest first, with each format's cards (admin only).",
  tags: ["Admin"],
  responses: {
    200: jsonSuccessResponse(
      z.array(adminCmoVideoFormatSchema),
      "Video formats, newest first",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    return ok(c, await listCmoVideoFormats());
  });
}
