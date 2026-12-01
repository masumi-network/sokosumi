import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  companyProfileSchema,
  putCompanyProfileRequestSchema,
} from "@/schemas/company.schema";
import { putCompanyProfile } from "@/services/company.service";
import { companyActor } from "../context";

const route = createRoute({
  method: "put",
  path: "/profile",
  tags: ["Company"],
  description:
    "Save the company profile: legal details, trading name, headcount and description. Every data room of the workspace shows the legal details on its Company page. Owner and admins.",
  request: {
    body: {
      required: true,
      content: {
        "application/json": { schema: putCompanyProfileRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(companyProfileSchema, "Profile"),
    400: jsonErrorResponse("Bad Request"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const actor = await companyActor(c);
    const profile = await putCompanyProfile(actor, c.req.valid("json"));
    return ok(c, companyProfileSchema.parse(profile));
  });
}
