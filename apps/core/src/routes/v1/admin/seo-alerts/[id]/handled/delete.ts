import { createRoute } from "@hono/zod-openapi";
import { conflict } from "@/helpers/error";
import { jsonErrorResponse } from "@/helpers/openapi";
import { empty } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireAdminAuthContext } from "@/middleware/auth";
import {
  adminSeoAlertParams,
  adminSeoAlertReopenQuery,
} from "@/schemas/admin-seo-alerts.schema";
import { reopenAdminSeoAlert } from "@/services/admin-seo-alert-handled";

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(
    createRoute({
      method: "delete",
      path: "/seo-alerts/{id}/handled",
      operationId: "reopenAdminSeoAlert",
      tags: ["Admin"],
      description:
        "Delete the handling staff saw, so the alert is open. An open alert stays open, also for an unknown alert id, so a repeated call is safe.",
      request: { params: adminSeoAlertParams, query: adminSeoAlertReopenQuery },
      responses: {
        204: { description: "Alert is open" },
        409: jsonErrorResponse(
          "Conflict - the alert handling changed after the page loaded",
        ),
        422: jsonErrorResponse("Unprocessable Entity - validation failed"),
        401: jsonErrorResponse("Unauthorized"),
        403: jsonErrorResponse("Forbidden"),
      },
    }),
    async (c) => {
      requireAdminAuthContext(c.var.authContext);
      const { id } = c.req.valid("param");
      const { seenAt } = c.req.valid("query");
      if ((await reopenAdminSeoAlert({ alertId: id, seenAt })) === "changed") {
        throw conflict("The alert handling changed after the page loaded");
      }
      return empty(c);
    },
  );
}
