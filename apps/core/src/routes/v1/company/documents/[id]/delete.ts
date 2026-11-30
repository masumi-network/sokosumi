import { createRoute, z } from "@hono/zod-openapi";
import { jsonErrorResponse } from "@/helpers/openapi";
import { empty } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { deleteCompanyDocument } from "@/services/company.service";
import { companyActor } from "../../context";

const route = createRoute({
  method: "delete",
  path: "/documents/{id}",
  tags: ["Company"],
  description:
    "Remove a document; a copy shared to a data room goes with it. Owner and admins.",
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    204: { description: "Removed" },
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const actor = await companyActor(c);
    await deleteCompanyDocument(actor, c.req.valid("param").id);
    return empty(c);
  });
}
