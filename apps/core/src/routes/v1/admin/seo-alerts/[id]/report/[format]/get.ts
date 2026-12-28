import { createRoute, z } from "@hono/zod-openapi";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse } from "@/helpers/openapi";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  auditSeoRead,
  openSeoReport,
  seoAdmin,
} from "@/services/admin-seo-report";

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(
    createRoute({
      method: "get",
      path: "/seo-alerts/{id}/report/{format}",
      operationId: "getAdminSeoAuditReport",
      tags: ["Admin"],
      description:
        "Read the original report delivered by the SEO worker. Requires an interactive platform admin session.",
      request: {
        params: z.object({
          id: z.uuid().openapi({ param: { name: "id", in: "path" } }),
          format: z
            .enum(["pdf", "markdown", "json"])
            .openapi({ param: { name: "format", in: "path" } }),
        }),
      },
      responses: {
        200: {
          description: "Original SEO report file",
          content: { "*/*": { schema: { type: "string", format: "binary" } } },
        },
        401: jsonErrorResponse("Unauthorized"),
        403: jsonErrorResponse("Forbidden"),
        404: jsonErrorResponse("Report unavailable"),
      },
    }),
    async (c) => {
      const admin = seoAdmin(c.var.authContext);
      const { id, format } = c.req.valid("param");
      c.header("Cache-Control", "private, no-store");
      const file = await openSeoReport(id, format);
      if (!file) throw notFound("Report unavailable");
      auditSeoRead(admin.userId, id, format);
      return c.body(file.stream, 200, {
        "content-type": file.type,
        "content-length": String(file.size),
        "content-disposition": 'attachment; filename="' + file.name + '"',
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
      });
    },
  );
}
