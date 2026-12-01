import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { companySchema } from "@/schemas/company.schema";
import { readCompany } from "@/services/company.service";
import { companyActor } from "./context";

const route = createRoute({
  method: "get",
  path: "/",
  tags: ["Company"],
  description:
    "The Company tab of the active organization workspace in one read: profile, team, holidays, rounds and documents, cut to what the caller may see. The owner and admins see everything but compensation; a member sees their own row and holidays. 404 in a personal workspace.",
  responses: {
    200: jsonSuccessResponse(companySchema, "Company"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const actor = await companyActor(c);
    return ok(c, companySchema.parse(await readCompany(actor)));
  });
}
