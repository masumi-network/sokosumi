import { createRoute, z } from "@hono/zod-openapi";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireAdminAuthContext } from "@/middleware/auth";
import { seoAuditTimelineSchema } from "@/schemas/seo-audit-price.schema";
import { readAdminSeoTimeline } from "@/services/admin-seo-alerts";

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(
    createRoute({
      method: "get",
      path: "/seo-alerts/{id}/timeline",
      operationId: "getAdminSeoAuditTimeline",
      tags: ["Admin"],
      description:
        "Recorded timings and filtered intermediate results for one metered SEO analysis run.",
      request: {
        params: z.object({
          id: z.uuid().openapi({
            param: { name: "id", in: "path" },
            description: "Analysis run id",
          }),
        }),
      },
      responses: {
        200: jsonSuccessResponse(
          seoAuditTimelineSchema,
          "Recorded audit steps",
        ),
        401: jsonErrorResponse("Unauthorized"),
        403: jsonErrorResponse("Forbidden"),
        404: jsonErrorResponse("No recording for this run"),
      },
    }),
    async (c) => {
      requireAdminAuthContext(c.var.authContext);
      const data = await readAdminSeoTimeline(c.req.valid("param").id);
      if (!data) throw notFound("No recording for this run");
      c.header("Cache-Control", "private, no-store");
      return ok(c, data);
    },
  );
}
