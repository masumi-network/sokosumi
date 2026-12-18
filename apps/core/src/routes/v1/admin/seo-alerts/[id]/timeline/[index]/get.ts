import { createRoute, z } from "@hono/zod-openapi";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireAdminAuthContext } from "@/middleware/auth";
import { readAdminSeoStep } from "@/services/admin-seo-step";

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(
    createRoute({
      method: "get",
      path: "/seo-alerts/{id}/timeline/{index}",
      operationId: "getAdminSeoAuditStep",
      tags: ["Admin"],
      description:
        "Download one recorded step. Requires admin and current report access.",
      request: {
        params: z.object({
          id: z.uuid().openapi({ param: { name: "id", in: "path" } }),
          index: z.coerce
            .number()
            .int()
            .min(0)
            .max(1499)
            .openapi({ param: { name: "index", in: "path" } }),
        }),
      },
      responses: {
        200: jsonSuccessResponse(
          z.object({ json: z.string() }),
          "Recorded input, output and evidence as JSON",
        ),
        401: jsonErrorResponse("Unauthorized"),
        403: jsonErrorResponse("Forbidden"),
        404: jsonErrorResponse("Snapshot unavailable"),
      },
    }),
    async (c) => {
      const user = requireAdminAuthContext(c.var.authContext);
      const { id, index } = c.req.valid("param");
      c.header("Cache-Control", "private, no-store");
      const result = await readAdminSeoStep(id, index, user.userId);
      if (!result) throw notFound("Snapshot unavailable");
      // Verify the exact span before emitting any bytes. Stream the usual success
      // envelope so the serverless response buffer cannot truncate large steps.
      const response = ok(c, result);
      const body = await response.blob();
      return new Response(body.stream(), response) as typeof response;
    },
  );
}
