import { createRoute, z } from "@hono/zod-openapi";
import { jsonErrorResponse } from "@/helpers/openapi";
import { empty } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { deleteCompanyPerson } from "@/services/company.service";
import { companyActor } from "../../context";

const route = createRoute({
  method: "delete",
  path: "/people/{id}",
  tags: ["Company"],
  description:
    "Remove someone without a Sokosumi account from the team, with their holidays and compensation. A member leaves the team by leaving the organization. Owner and admins.",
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
    await deleteCompanyPerson(actor, c.req.valid("param").id);
    return empty(c);
  });
}
