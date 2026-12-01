import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse } from "@/helpers/openapi";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { exportCompanyLeaveCsv } from "@/services/company.service";
import { companyActor } from "../context";

const route = createRoute({
  method: "get",
  path: "/leave/export.csv",
  tags: ["Company"],
  description:
    "Every leave record the caller may see, as CSV: person, from, to, kind, days, note.",
  responses: {
    200: {
      description: "Leave as CSV",
      content: { "text/csv": { schema: { type: "string" } } },
    },
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const actor = await companyActor(c);
    const csv = await exportCompanyLeaveCsv(actor);
    const day = new Date().toISOString().slice(0, 10);
    return c.body(csv, 200, {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="holidays-${day}.csv"`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    });
  });
}
