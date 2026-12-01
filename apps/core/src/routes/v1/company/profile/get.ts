import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { companyProfileReadSchema } from "@/schemas/company.schema";
import { readCompanyProfile } from "@/services/company.service";
import { companyActor } from "../context";

const route = createRoute({
  method: "get",
  path: "/profile",
  tags: ["Company"],
  description:
    "The company profile alone: legal details, trading name, headcount and description, or a draft from the newest data room when none is stored. Owner and admins; a member gets `source: none`. 404 in a personal workspace.",
  responses: {
    200: jsonSuccessResponse(companyProfileReadSchema, "Profile"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const actor = await companyActor(c);
    return ok(
      c,
      companyProfileReadSchema.parse(await readCompanyProfile(actor)),
    );
  });
}
