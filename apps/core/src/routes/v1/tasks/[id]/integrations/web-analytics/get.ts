import { createRoute, z } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { seoTaskWebAnalyticsStatusSchema } from "@/schemas/seo-web-analytics.schema";
import { getSeoTaskWebAnalyticsStatus } from "@/services/seo-task-web-analytics.service";

const route = createRoute({
  method: "get",
  path: "/{id}/integrations/web-analytics",
  tags: ["Tasks"],
  description:
    "The web analytics sources frozen when this full audit was approved, and whether the configured SEO worker can still read each one through Core. No credential or account id is returned.",
  request: { params: z.object({ id: z.string().min(1).max(128) }) },
  responses: {
    200: jsonSuccessResponse(
      seoTaskWebAnalyticsStatusSchema,
      "Web analytics sources for the audit Task",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse("Conflict"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    c.header("Cache-Control", "no-store");
    return ok(
      c,
      await getSeoTaskWebAnalyticsStatus(
        c.var.authContext,
        c.req.valid("param").id,
      ),
    );
  });
}
