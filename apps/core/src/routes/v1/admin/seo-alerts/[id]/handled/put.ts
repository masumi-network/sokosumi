import { createRoute } from "@hono/zod-openapi";
import { conflict, notFound } from "@/helpers/error";
import { jsonErrorResponse } from "@/helpers/openapi";
import { empty } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireAdminAuthContext } from "@/middleware/auth";
import {
  adminSeoAlertHandledBody,
  adminSeoAlertParams,
} from "@/schemas/admin-seo-alerts.schema";
import { markAdminSeoAlertHandled } from "@/services/admin-seo-alert-handled";

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(
    createRoute({
      method: "put",
      path: "/seo-alerts/{id}/handled",
      operationId: "markAdminSeoAlertHandled",
      tags: ["Admin"],
      description:
        "Mark an SEO alert handled for the run and reasons staff saw. A newer run, a new reason or a new event on an alerting run opens it again.",
      request: {
        params: adminSeoAlertParams,
        body: {
          required: true,
          content: { "application/json": { schema: adminSeoAlertHandledBody } },
        },
      },
      responses: {
        204: { description: "Alert marked handled" },
        404: jsonErrorResponse("Not Found - the run is not part of this alert"),
        409: jsonErrorResponse(
          "Conflict - the alert handling changed after the page loaded",
        ),
        422: jsonErrorResponse("Unprocessable Entity - validation failed"),
        401: jsonErrorResponse("Unauthorized"),
        403: jsonErrorResponse("Forbidden"),
      },
    }),
    async (c) => {
      const { userId } = requireAdminAuthContext(c.var.authContext);
      const { id } = c.req.valid("param");
      const { runId, reasons, note, seenAt } = c.req.valid("json");
      const result = await markAdminSeoAlertHandled({
        alertId: id,
        runId,
        reasons: [...new Set(reasons)],
        note: note || null,
        handledBy: userId,
        seenAt: seenAt ?? null,
      });
      if (result === "notFound") {
        throw notFound("Run not found for this alert");
      }
      if (result === "changed") {
        throw conflict("The alert handling changed after the page loaded");
      }
      return empty(c);
    },
  );
}
