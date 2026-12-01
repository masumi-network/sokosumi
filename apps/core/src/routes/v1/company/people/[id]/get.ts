import { createRoute, z } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { companyPersonDetailSchema } from "@/schemas/company.schema";
import { readCompanyPerson } from "@/services/company.service";
import { companyActor } from "../../context";

const route = createRoute({
  method: "get",
  path: "/people/{id}",
  tags: ["Company"],
  description:
    "One person with their contact and personal details; the owner also gets compensation. A member reads their own row only.",
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: jsonSuccessResponse(companyPersonDetailSchema, "Person"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const actor = await companyActor(c);
    const person = await readCompanyPerson(actor, c.req.valid("param").id);
    return ok(c, companyPersonDetailSchema.parse(person));
  });
}
