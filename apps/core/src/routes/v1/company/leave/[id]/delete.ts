import { createRoute, z } from "@hono/zod-openapi";
import { jsonErrorResponse } from "@/helpers/openapi";
import { empty } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { deleteCompanyLeave } from "@/services/company.service";
import { companyActor } from "../../context";

const route = createRoute({
  method: "delete",
  path: "/leave/{id}",
  tags: ["Company"],
  description: "Remove a leave record the caller may see.",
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
    await deleteCompanyLeave(actor, c.req.valid("param").id);
    return empty(c);
  });
}
